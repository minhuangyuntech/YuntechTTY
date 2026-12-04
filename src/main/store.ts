import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { safeStorage } from 'electron'
import { DEFAULT_SETTINGS } from '@shared/agents'
import type { AiKeyProvider, Profile, ProfileInput, Settings } from '@shared/types'
import type { KnownHostEntry, KnownHostsStore } from './core/connection'
import type { ResolvedProfile } from './core/manager'

interface ProfileRecord extends Omit<Profile, 'hasPassword' | 'hasPassphrase' | 'hasSudoPassword'> {
  passwordEnc?: string
  passphraseEnc?: string
  sudoPasswordEnc?: string
}

/** 未在介面儲存金鑰時，改讀這些環境變數 */
const AI_KEY_ENV: Record<AiKeyProvider, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  openai: 'OPENAI_API_KEY'
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

function writeJson(file: string, data: unknown): void {
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(tmp, file)
}

/** 本機設定儲存：profiles.json、settings.json、known_hosts.json（皆在 userData 資料夾） */
export class Store implements KnownHostsStore {
  private profiles: ProfileRecord[]
  settings: Settings
  private known: Record<string, KnownHostEntry>
  /** AI API Key（加密）存放於 secrets.json，與一般設定分開 */
  private aiKeys: Record<string, string>
  private aiKeysMem: Record<string, string> = {}
  /** 無法加密儲存時，密碼只保留在記憶體（本次執行有效） */
  private sessionSecrets = new Map<string, { password?: string; passphrase?: string; sudo?: string }>()

  constructor(private dir: string) {
    fs.mkdirSync(dir, { recursive: true })
    this.profiles = readJson<ProfileRecord[]>(this.file('profiles.json'), [])
    const saved = readJson<Partial<Settings>>(this.file('settings.json'), {})
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...saved,
      ai: { ...DEFAULT_SETTINGS.ai, ...(saved.ai ?? {}) },
      x11: { ...DEFAULT_SETTINGS.x11, ...(saved.x11 ?? {}) }
    }
    this.aiKeys = readJson<Record<string, string>>(this.file('secrets.json'), {})
    this.migrateOpenRouter()
    this.purgeWeaklyEncrypted()
    this.known = readJson<Record<string, KnownHostEntry>>(this.file('known_hosts.json'), {})
  }

  /** 舊版以「OpenAI 相容 + OpenRouter 網址」設定的使用者，改用獨立的 OpenRouter 服務 */
  private migrateOpenRouter(): void {
    const ai = this.settings.ai
    if (ai.provider !== 'openai' || !/openrouter\.ai/i.test(ai.openaiBaseUrl)) return
    this.settings = {
      ...this.settings,
      ai: {
        ...ai,
        provider: 'openrouter',
        openrouterModel: ai.openrouterModel || ai.openaiModel,
        openaiBaseUrl: 'https://api.openai.com/v1',
        openaiModel: ''
      }
    }
    if (this.aiKeys.openai && !this.aiKeys.openrouter) {
      this.aiKeys.openrouter = this.aiKeys.openai
      delete this.aiKeys.openai
      writeJson(this.file('secrets.json'), this.aiKeys)
    }
    writeJson(this.file('settings.json'), this.settings)
  }

  private file(name: string): string {
    return path.join(this.dir, name)
  }

  /**
   * Linux 沒有 GNOME Keyring／KWallet 時，safeStorage 會改用寫死在程式裡的金鑰（basic_text），
   * 等同明文。這種情況視為「無法加密」：密碼只放記憶體，不寫入磁碟。
   */
  get weakBackend(): boolean {
    try {
      return process.platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text'
    } catch {
      return false
    }
  }

  get encryptionAvailable(): boolean {
    try {
      return safeStorage.isEncryptionAvailable() && !this.weakBackend
    } catch {
      return false
    }
  }

  /** 舊版在 basic_text 下存過的密碼：解開後只留在本次執行的記憶體，並從磁碟移除 */
  private purgeWeaklyEncrypted(): void {
    if (!this.weakBackend) return
    let changed = false
    for (const r of this.profiles) {
      const mem = this.sessionSecrets.get(r.id) ?? {}
      const take = (k: 'passwordEnc' | 'passphraseEnc' | 'sudoPasswordEnc', m: 'password' | 'passphrase' | 'sudo'): void => {
        if (!r[k]) return
        mem[m] = this.dec(r[k])
        delete r[k]
        changed = true
      }
      take('passwordEnc', 'password')
      take('passphraseEnc', 'passphrase')
      take('sudoPasswordEnc', 'sudo')
      this.sessionSecrets.set(r.id, mem)
    }
    if (changed) this.saveProfiles()
    const keys = Object.keys(this.aiKeys)
    for (const k of keys) {
      const v = this.dec(this.aiKeys[k])
      if (v) this.aiKeysMem[k] = v
      delete this.aiKeys[k]
    }
    if (keys.length) writeJson(this.file('secrets.json'), this.aiKeys)
  }

  private enc(v: string): string | undefined {
    if (!this.encryptionAvailable) return undefined
    return safeStorage.encryptString(v).toString('base64')
  }

  private dec(v?: string): string | undefined {
    if (!v) return undefined
    try {
      return safeStorage.decryptString(Buffer.from(v, 'base64'))
    } catch {
      return undefined
    }
  }

  // ---------- known hosts ----------
  get(id: string): KnownHostEntry | undefined {
    return this.known[id]
  }
  set(id: string, v: KnownHostEntry): void {
    this.known[id] = v
    writeJson(this.file('known_hosts.json'), this.known)
  }
  listKnownHosts(): (KnownHostEntry & { id: string })[] {
    return Object.entries(this.known).map(([id, v]) => ({ id, ...v }))
  }
  removeKnownHost(id: string): void {
    delete this.known[id]
    writeJson(this.file('known_hosts.json'), this.known)
  }

  // ---------- settings ----------
  setSettings(partial: Partial<Settings>): Settings {
    this.settings = {
      ...this.settings,
      ...partial,
      ai: { ...this.settings.ai, ...(partial.ai ?? {}) },
      x11: { ...this.settings.x11, ...(partial.x11 ?? {}) }
    }
    writeJson(this.file('settings.json'), this.settings)
    return this.settings
  }

  // ---------- AI API keys ----------
  /** 取得 API Key：介面設定（加密）優先，其次是環境變數 */
  getAiKey(provider: AiKeyProvider): { key?: string; source: 'saved' | 'env' | 'none' } {
    const saved = this.dec(this.aiKeys[provider]) ?? this.aiKeysMem[provider]
    if (saved) return { key: saved, source: 'saved' }
    const env = process.env[AI_KEY_ENV[provider]]
    if (env) return { key: env, source: 'env' }
    return { source: 'none' }
  }

  setAiKey(provider: AiKeyProvider, key: string | null): void {
    delete this.aiKeys[provider]
    delete this.aiKeysMem[provider]
    if (key) {
      const e = this.enc(key.trim())
      if (e) this.aiKeys[provider] = e
      else this.aiKeysMem[provider] = key.trim()
    }
    writeJson(this.file('secrets.json'), this.aiKeys)
  }

  // ---------- profiles ----------
  private toPublic(r: ProfileRecord): Profile {
    const { passwordEnc, passphraseEnc, sudoPasswordEnc, ...rest } = r
    return { ...rest, hasPassword: !!passwordEnc, hasPassphrase: !!passphraseEnc, hasSudoPassword: !!sudoPasswordEnc }
  }

  private saveProfiles(): void {
    writeJson(this.file('profiles.json'), this.profiles)
  }

  listProfiles(): Profile[] {
    return this.profiles.map((p) => this.toPublic(p))
  }

  upsertProfile(input: ProfileInput): Profile {
    const existing = input.id ? this.profiles.find((p) => p.id === input.id) : undefined
    const rec: ProfileRecord = existing ?? {
      id: randomUUID(),
      name: input.name,
      host: input.host,
      port: input.port,
      username: input.username,
      auth: input.auth,
      sudoUseLoginPassword: true,
      createdAt: Date.now()
    }
    // 只接受 ProfileInput 的欄位，避免介面傳來的衍生欄位（hasPassword 等）寫進檔案
    const { password, passphrase, sudoPassword, id: _id, ...fields } = input as ProfileInput & Record<string, unknown>
    for (const k of ['hasPassword', 'hasPassphrase', 'hasSudoPassword', 'createdAt', 'lastUsedAt']) delete (fields as Record<string, unknown>)[k]
    Object.assign(rec, fields)
    rec.name = (input.name || `${input.username}@${input.host}`).trim()
    rec.host = input.host.trim()
    rec.username = input.username.trim()
    rec.port = Number(input.port) || 22
    rec.sudoUseLoginPassword = input.sudoUseLoginPassword ?? rec.sudoUseLoginPassword ?? true
    const applySecret = (key: 'passwordEnc' | 'passphraseEnc' | 'sudoPasswordEnc', v: string | null | undefined): void => {
      if (v === null || v === '') delete rec[key]
      else if (typeof v === 'string') {
        const e = this.enc(v)
        if (e) rec[key] = e
      }
    }
    applySecret('passwordEnc', password)
    applySecret('passphraseEnc', passphrase)
    applySecret('sudoPasswordEnc', sudoPassword)
    if (!this.encryptionAvailable) {
      const mem = this.sessionSecrets.get(rec.id) ?? {}
      if (password !== undefined) mem.password = password || undefined
      if (passphrase !== undefined) mem.passphrase = passphrase || undefined
      if (sudoPassword !== undefined) mem.sudo = sudoPassword || undefined
      this.sessionSecrets.set(rec.id, mem)
    }
    if (!existing) this.profiles.push(rec)
    this.saveProfiles()
    return this.toPublic(rec)
  }

  deleteProfile(id: string): void {
    this.profiles = this.profiles.filter((p) => p.id !== id)
    for (const p of this.profiles) if (p.jumpProfileId === id) delete p.jumpProfileId
    this.saveProfiles()
  }

  findByName(name: string): Profile | undefined {
    const r = this.profiles.find((p) => p.name === name)
    return r && this.toPublic(r)
  }

  resolve(id: string, depth = 0): ResolvedProfile | null {
    const r = this.profiles.find((p) => p.id === id)
    if (!r) return null
    const jump = r.jumpProfileId && depth < 3 ? this.resolve(r.jumpProfileId, depth + 1) : null
    const mem = this.sessionSecrets.get(r.id) ?? {}
    return {
      profileId: r.id,
      title: r.name,
      host: r.host,
      port: r.port,
      username: r.username,
      auth: r.auth,
      keyPath: r.keyPath,
      password: this.dec(r.passwordEnc) ?? mem.password,
      passphrase: this.dec(r.passphraseEnc) ?? mem.passphrase,
      sudoPassword: this.dec(r.sudoPasswordEnc) ?? mem.sudo,
      sudoUseLoginPassword: r.sudoUseLoginPassword ?? true,
      keepaliveSec: r.keepaliveSec,
      x11: !!r.x11,
      jump: jump ?? undefined,
      color: r.color,
      forwards: r.forwards
    }
  }

  remember(id: string, kind: 'password' | 'passphrase' | 'sudo', value: string): void {
    const r = this.profiles.find((p) => p.id === id)
    if (!r) return
    const e = this.enc(value)
    if (!e) {
      const mem = this.sessionSecrets.get(id) ?? {}
      mem[kind] = value
      this.sessionSecrets.set(id, mem)
      return
    }
    if (kind === 'password') r.passwordEnc = e
    else if (kind === 'passphrase') r.passphraseEnc = e
    else r.sudoPasswordEnc = e
    this.saveProfiles()
  }

  touch(id: string): void {
    const r = this.profiles.find((p) => p.id === id)
    if (!r) return
    r.lastUsedAt = Date.now()
    this.saveProfiles()
  }
}
