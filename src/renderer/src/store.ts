import { create } from 'zustand'
import { allAgents, DEFAULT_SETTINGS } from '@shared/agents'
import { buildAgentCommand, errorCode, errorMessage, posix, sanitizeTmuxName, shq } from '@shared/shell'
import type {
  ActiveForward,
  TermNotice,
  X11App,
  AgentDef,
  ConnInfo,
  Profile,
  PromptKind,
  PromptRequest,
  Settings,
  TermExitInfo,
  TransferInfo
} from '@shared/types'
import { resolveLang, setLang, t as tt, type Lang } from '@shared/i18n'

export const api = window.api
export const isMac = api.platform === 'darwin'

export type PanelId = 'sessions' | 'files' | 'agents' | 'tools' | 'commands'

export type TermStatus = 'pending' | 'open' | 'closed' | 'disconnected' | 'error'

export interface TerminalTab {
  kind: 'terminal'
  id: string
  title: string
  connId: string
  profileId: string
  status: TermStatus
  generation: number
  initialCommand?: string
  reopenCommand?: string
  autoSudo?: boolean
  root?: boolean
  agentId?: string
  tmuxSession?: string
  cwd?: string
  exitInfo?: TermExitInfo
  error?: string
  prompt: PromptKind | null
  /** 偵測到圖形程式無法開啟畫面時的提示 */
  notice?: TermNotice | null
  composerOpen: boolean
  /** 右側 AI 助理（翻譯／摘要）面板 */
  aiOpen?: boolean
}

export type EditorSource =
  | { type: 'remote'; connId: string; profileId: string; path: string; sudo: boolean }
  | { type: 'local'; path: string }

export interface EditorTab {
  kind: 'editor'
  id: string
  title: string
  source: EditorSource
  encoding: string
  initialContent: string
  dirty: boolean
  /** 遞增時編輯器會以 initialContent 重新載入 */
  loadVersion: number
}

export type Tab = TerminalTab | EditorTab

export interface Toast {
  id: string
  kind: 'info' | 'success' | 'error' | 'warn'
  text: string
}

export type DialogReq =
  | {
      id: string
      kind: 'input'
      title: string
      label?: string
      value?: string
      placeholder?: string
      okLabel?: string
      password?: boolean
      multiline?: boolean
      resolve(v: string | null): void
    }
  | { id: string; kind: 'confirm'; title: string; message: string; danger?: boolean; okLabel?: string; resolve(v: boolean): void }
  | {
      id: string
      kind: 'chmod'
      path: string
      mode: number
      isDir: boolean
      sudo: boolean
      owner?: string
      resolve(v: { mode: number; recursive: boolean; owner?: string } | null): void
    }
  | { id: string; kind: 'text'; title: string; text: string; resolve(v: null): void }

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never
type DialogInput = DistributiveOmit<DialogReq, 'id' | 'resolve'>

export const uid = (): string =>
  (crypto as Crypto & { randomUUID?: () => string }).randomUUID?.() ?? Math.random().toString(36).slice(2)

interface State {
  ready: boolean
  appVersion: string
  /** 作業系統語言（「跟隨系統」時使用） */
  systemLocale: string
  encryptionAvailable: boolean
  profiles: Profile[]
  settings: Settings
  conns: Record<string, ConnInfo>
  tabs: Tab[]
  activeTabId: string | null
  panel: PanelId | null
  focusConnId: string | null
  filesCwd: Record<string, string>
  transfers: TransferInfo[]
  forwards: ActiveForward[]
  x11Apps: X11App[]
  toasts: Toast[]
  dialogs: DialogReq[]
  prompts: PromptRequest[]
  drafts: Record<string, string>
  profileEditor: { open: boolean; profile?: Profile; preset?: Partial<Profile> }
  settingsOpen: boolean
  sudoRunConn: string | null
}

export const useStore = create<State>(() => ({
  ready: false,
  appVersion: '',
  systemLocale: '',
  encryptionAvailable: true,
  profiles: [],
  settings: DEFAULT_SETTINGS,
  conns: {},
  tabs: [],
  activeTabId: null,
  panel: 'sessions',
  focusConnId: null,
  filesCwd: {},
  transfers: [],
  forwards: [],
  x11Apps: [],
  toasts: [],
  dialogs: [],
  prompts: [],
  drafts: {},
  profileEditor: { open: false },
  settingsOpen: false,
  sudoRunConn: null
}))

const set = useStore.setState
const get = useStore.getState

// ---------------- 小工具 ----------------

export function toast(text: string, kind: Toast['kind'] = 'info'): void {
  const id = uid()
  // 相同內容的提示只留最新一則（例如拖曳複製後又按 Ctrl+C）
  set((s) => ({ toasts: [...s.toasts.filter((t) => t.text !== text || t.kind !== kind).slice(-4), { id, kind, text }] }))
  setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === 'error' ? 8000 : 4000)
}

export function toastError(e: unknown, prefix = ''): void {
  const code = errorCode(e)
  if (code === 'CANCELED') return
  toast((prefix ? tt('{context}：', { context: prefix }) : '') + errorMessage(e).replace(/^\[\w+\]\s*/, ''), 'error')
}

function openDialog<T>(d: DialogInput): Promise<T> {
  return new Promise<T>((resolve) => {
    const id = uid()
    const req = {
      ...d,
      id,
      resolve: (v: T) => {
        set((s) => ({ dialogs: s.dialogs.filter((x) => x.id !== id) }))
        resolve(v)
      }
    } as unknown as DialogReq
    set((s) => ({ dialogs: [...s.dialogs, req] }))
  })
}

export const dialogs = {
  input: (o: Omit<Extract<DialogReq, { kind: 'input' }>, 'id' | 'resolve' | 'kind'>) =>
    openDialog<string | null>({ kind: 'input', ...o }),
  confirm: (o: Omit<Extract<DialogReq, { kind: 'confirm' }>, 'id' | 'resolve' | 'kind'>) =>
    openDialog<boolean>({ kind: 'confirm', ...o }),
  chmod: (o: Omit<Extract<DialogReq, { kind: 'chmod' }>, 'id' | 'resolve' | 'kind'>) =>
    openDialog<{ mode: number; recursive: boolean; owner?: string } | null>({ kind: 'chmod', ...o }),
  text: (title: string, text: string) => openDialog<null>({ kind: 'text', title, text })
}

export function profileOf(id: string): Profile | undefined {
  return get().profiles.find((p) => p.id === id)
}

export function connLabel(c?: ConnInfo): string {
  if (!c) return ''
  return `${c.username}@${c.host}${c.port !== 22 ? ':' + c.port : ''}`
}

export function connectedConns(): ConnInfo[] {
  return Object.values(get().conns).filter((c) => c.status === 'connected')
}

export function agentsList(): AgentDef[] {
  return allAgents(get().settings)
}

// ---------------- 初始化與事件 ----------------

let initialized = false
export async function init(): Promise<void> {
  if (initialized) return
  initialized = true
  const [info, profiles, settings, conns, forwards, x11Apps] = await Promise.all([
    api.app.info(),
    api.profiles.list(),
    api.settings.get(),
    api.conn.list(),
    api.fwd.list(),
    api.x11.apps()
  ])
  applyLang(settings.lang, info.locale)
  set({
    ready: true,
    appVersion: info.version,
    systemLocale: info.locale,
    encryptionAvailable: info.encryptionAvailable,
    profiles,
    settings,
    conns: Object.fromEntries(conns.map((c) => [c.id, c])),
    forwards,
    x11Apps
  })
  try {
    const w = Number(localStorage.getItem('yt.sideWidth'))
    if (w) document.documentElement.style.setProperty('--side-w', `${w}px`)
  } catch {
    /* ignore */
  }

  api.conn.onStatus((info) => {
    // X11 出現新的問題（本機 X 伺服器沒開、伺服器拒絕等）時提示一次
    const prevErr = get().conns[info.id]?.x11?.lastError
    const err = info.x11?.lastError
    if (err && err !== prevErr) toast(tt('X11：{err}', { err }), 'warn')
    set((s) => {
      const conns = { ...s.conns }
      if (info.status === 'disconnected' && !s.conns[info.id]) return {}
      conns[info.id] = info
      return { conns }
    })
  })
  api.term.onExit((termId, info) => updateTerm(termId, { status: info.reason === 'disconnected' ? 'disconnected' : 'closed', exitInfo: info, prompt: null }))
  api.term.onPrompt((termId, kind) => updateTerm(termId, { prompt: kind }))
  api.term.onNotice((termId, kind) => updateTerm(termId, { notice: kind }))
  api.transfer.onProgress((t) =>
    set((s) => {
      const list = s.transfers.filter((x) => x.id !== t.id)
      return { transfers: [t, ...list].slice(0, 30) }
    })
  )
  api.fwd.onChange((list) => set({ forwards: list }))
  api.x11.onApps((list) => set({ x11Apps: list }))
  api.prompts.onRequest((req) => set((s) => ({ prompts: [...s.prompts, req] })))
}

export function respondPrompt(id: string, value: unknown): void {
  api.prompts.respond(id, value)
  set((s) => ({ prompts: s.prompts.filter((p) => p.id !== id) }))
}

export async function refreshProfiles(): Promise<void> {
  set({ profiles: await api.profiles.list() })
}

export async function saveSettings(partial: Partial<Settings>): Promise<void> {
  const settings = await api.settings.set(partial)
  if ('lang' in partial) applyLang(settings.lang, get().systemLocale)
  set({ settings })
}

const HTML_LANG: Record<Lang, string> = { 'zh-TW': 'zh-Hant-TW', 'zh-CN': 'zh-Hans-CN', ja: 'ja', en: 'en' }

/** 套用介面語言：t() 立即改用新語言，<html lang> 讓中日文字形與字型跟著切換 */
function applyLang(setting: Settings['lang'], systemLocale: string): void {
  const lang = resolveLang(setting, [systemLocale, ...navigator.languages])
  setLang(lang)
  document.documentElement.lang = HTML_LANG[lang]
}

// ---------------- 分頁 ----------------

export function updateTerm(id: string, patch: Partial<TerminalTab>): void {
  set((s) => ({
    tabs: s.tabs.map((t) => (t.id === id && t.kind === 'terminal' ? { ...t, ...patch } : t))
  }))
}

export function updateEditor(id: string, patch: Partial<EditorTab>): void {
  set((s) => ({ tabs: s.tabs.map((t) => (t.id === id && t.kind === 'editor' ? { ...t, ...patch } : t)) }))
}

export function setActiveTab(id: string | null): void {
  const tab = get().tabs.find((t) => t.id === id)
  const connId = tab?.kind === 'terminal' ? tab.connId : tab?.kind === 'editor' && tab.source.type === 'remote' ? tab.source.connId : null
  set((s) => ({ activeTabId: id, focusConnId: connId ?? s.focusConnId }))
}

function addTab(tab: Tab): void {
  set((s) => {
    const idx = s.tabs.findIndex((t) => t.id === s.activeTabId)
    const tabs = [...s.tabs]
    tabs.splice(idx >= 0 ? idx + 1 : tabs.length, 0, tab)
    return { tabs }
  })
  setActiveTab(tab.id)
}

export async function closeTab(id: string): Promise<void> {
  const tab = get().tabs.find((t) => t.id === id)
  if (!tab) return
  if (tab.kind === 'editor' && tab.dirty) {
    const ok = await dialogs.confirm({
      title: tt('尚未儲存'),
      message: tt('「{title}」有尚未儲存的變更，確定要關閉嗎？', { title: tab.title }),
      danger: true,
      okLabel: tt('不儲存並關閉')
    })
    if (!ok) return
  }
  if (tab.kind === 'terminal' && tab.status === 'open') void api.term.close(tab.id)
  set((s) => {
    const idx = s.tabs.findIndex((t) => t.id === id)
    const tabs = s.tabs.filter((t) => t.id !== id)
    const drafts = { ...s.drafts }
    delete drafts[id]
    let active = s.activeTabId
    if (active === id) active = tabs[Math.min(idx, tabs.length - 1)]?.id ?? null
    return { tabs, drafts, activeTabId: active }
  })
  setActiveTab(get().activeTabId)
}

export function cycleTab(dir: 1 | -1): void {
  const { tabs, activeTabId } = get()
  if (!tabs.length) return
  const i = tabs.findIndex((t) => t.id === activeTabId)
  setActiveTab(tabs[(i + dir + tabs.length) % tabs.length].id)
}

// ---------------- 連線 ----------------

export async function connect(profileId: string, opts: { newConnection?: boolean; openTerminal?: boolean } = {}): Promise<string | null> {
  const p = profileOf(profileId)
  if (!p) return null
  if (!opts.newConnection) {
    const existing = Object.values(get().conns).find((c) => c.profileId === profileId && c.status === 'connected')
    if (existing) {
      if (opts.openTerminal !== false) openTerminal(existing.id)
      return existing.id
    }
  }
  const connId = uid()
  return connectWithId(profileId, connId, opts.openTerminal !== false)
}

async function connectWithId(profileId: string, connId: string, withTerminal: boolean): Promise<string | null> {
  const p = profileOf(profileId)
  if (!p) return null
  set((s) => ({
    conns: {
      ...s.conns,
      [connId]: {
        id: connId,
        profileId,
        title: p.name,
        host: p.host,
        port: p.port,
        username: p.username,
        status: 'connecting',
        sudoCached: false,
        color: p.color
      }
    },
    focusConnId: connId
  }))
  try {
    const info = await api.conn.open(profileId, connId)
    set((s) => ({
      conns: { ...s.conns, [connId]: info },
      filesCwd: { ...s.filesCwd, [connId]: s.filesCwd[connId] ?? (p.remoteDir || info.homeDir || '/') }
    }))
    void refreshProfiles()
    if (withTerminal) openTerminal(connId)
    return connId
  } catch (e) {
    set((s) => {
      const conns = { ...s.conns }
      const tabsUseIt = s.tabs.some((t) => t.kind === 'terminal' && t.connId === connId)
      if (tabsUseIt) conns[connId] = { ...conns[connId], status: 'error', error: errorMessage(e) }
      else delete conns[connId]
      return { conns, focusConnId: s.focusConnId === connId && !tabsUseIt ? null : s.focusConnId }
    })
    toastError(e, tt('無法連線到 {name}', { name: p.name }))
    return null
  }
}

export async function disconnect(connId: string): Promise<void> {
  await api.conn.close(connId)
  set((s) => {
    const conns = { ...s.conns }
    delete conns[connId]
    return {
      conns,
      tabs: s.tabs.map((t) =>
        t.kind === 'terminal' && t.connId === connId && t.status === 'open' ? { ...t, status: 'disconnected' as const } : t
      ),
      focusConnId: s.focusConnId === connId ? (Object.keys(conns)[0] ?? null) : s.focusConnId
    }
  })
}

/** 解析 user@host:port 或 ssh 指令格式，建立（或找到）設定並連線 */
export async function quickConnect(input: string): Promise<void> {
  const text = input.trim().replace(/^ssh\s+/, '')
  if (!text) return
  let port = 22
  const pm = /\s-p\s*(\d+)/.exec(text)
  let rest = text.replace(/\s-p\s*\d+/, '').trim()
  if (pm) port = Number(pm[1])
  let user = ''
  if (rest.includes('@')) {
    user = rest.slice(0, rest.lastIndexOf('@'))
    rest = rest.slice(rest.lastIndexOf('@') + 1)
  }
  const hm = /^\[?([^\]\s]+?)\]?(?::(\d+))?$/.exec(rest)
  if (!hm) return toast(tt('格式不正確，請輸入 使用者@主機[:連接埠]'), 'warn')
  const host = hm[1]
  if (hm[2]) port = Number(hm[2])
  if (!user) {
    const u = await dialogs.input({ title: tt('快速連線'), label: tt('登入 {host} 的使用者名稱', { host }) })
    if (!u) return
    user = u
  }
  let p = get().profiles.find((x) => x.host === host && x.username === user && x.port === port)
  if (!p) {
    p = await api.profiles.save({ name: `${user}@${host}${port !== 22 ? ':' + port : ''}`, host, port, username: user, auth: 'auto' })
    await refreshProfiles()
  }
  await connect(p.id)
}

// ---------------- 終端機 ----------------

export interface OpenTermOpts {
  title?: string
  initialCommand?: string
  reopenCommand?: string
  autoSudo?: boolean
  root?: boolean
  agentId?: string
  tmuxSession?: string
  cwd?: string
  composerOpen?: boolean
}

export function openTerminal(connId: string, o: OpenTermOpts = {}): string | null {
  const c = get().conns[connId]
  if (!c) return null
  const p = profileOf(c.profileId)
  let initial = o.initialCommand
  if (initial === undefined && p?.startupCommand) initial = p.startupCommand
  const tab: TerminalTab = {
    kind: 'terminal',
    id: uid(),
    title: o.title ?? (o.root ? `root@${c.host}` : c.title),
    connId,
    profileId: c.profileId,
    status: 'pending',
    generation: 0,
    initialCommand: initial,
    reopenCommand: o.reopenCommand ?? (o.root ? 'sudo -i' : o.cwd ? `cd ${shq(o.cwd)}` : p?.startupCommand),
    autoSudo: o.autoSudo,
    root: o.root,
    agentId: o.agentId,
    tmuxSession: o.tmuxSession,
    cwd: o.cwd,
    prompt: null,
    composerOpen: o.composerOpen ?? false,
    aiOpen: !!o.agentId && get().settings.ai.autoTranslateDefault
  }
  addTab(tab)
  return tab.id
}

export function openTerminalHere(connId: string, dir: string): void {
  openTerminal(connId, { initialCommand: `cd ${shq(dir)}`, cwd: dir, title: `${get().conns[connId]?.title ?? ''} · ${posix.basename(dir)}` })
}

export function openRootShell(connId: string): void {
  openTerminal(connId, { initialCommand: 'sudo -i', autoSudo: get().settings.sudoAutoFillRoot, root: true })
}

export function duplicateTerminal(tabId: string): void {
  const t = get().tabs.find((x) => x.id === tabId)
  if (!t || t.kind !== 'terminal') return
  openTerminal(t.connId, t.root ? { root: true, initialCommand: 'sudo -i', autoSudo: true } : t.cwd ? { initialCommand: `cd ${shq(t.cwd)}`, cwd: t.cwd } : {})
}

/** 重新開啟分頁的 shell；連線已中斷則先重新連線 */
export async function reopenTerminal(tabId: string): Promise<void> {
  const t = get().tabs.find((x) => x.id === tabId)
  if (!t || t.kind !== 'terminal') return
  const c = get().conns[t.connId]
  if (!c || c.status !== 'connected') {
    if (c?.status === 'connecting') return
    const ok = await connectWithId(t.profileId, t.connId, false)
    if (!ok) {
      updateTerm(tabId, { status: 'error', error: tt('重新連線失敗') })
      return
    }
  }
  updateTerm(tabId, {
    status: 'pending',
    generation: t.generation + 1,
    initialCommand: t.reopenCommand,
    autoSudo: t.root ? get().settings.sudoAutoFillRoot : false,
    exitInfo: undefined,
    error: undefined,
    prompt: null
  })
}

// ---------------- AI 代理 ----------------

export function launchAgent(connId: string, agent: AgentDef, o: { cwd: string; args?: string; tmux: boolean }): void {
  const c = get().conns[connId]
  if (!c) return
  const session = o.tmux ? sanitizeTmuxName(`yt-${agent.id}-${posix.basename(o.cwd) || 'root'}`) : null
  const cmd = buildAgentCommand({ command: agent.command, args: o.args, cwd: o.cwd, tmuxSession: session })
  openTerminal(connId, {
    title: `${agent.name} · ${posix.basename(o.cwd) || '/'}`,
    initialCommand: cmd,
    reopenCommand: session ? cmd : `cd ${shq(o.cwd)}`,
    agentId: agent.id,
    tmuxSession: session ?? undefined,
    cwd: o.cwd,
    composerOpen: true
  })
}

export function runInNewTerminal(connId: string, command: string, title: string): void {
  openTerminal(connId, { title, initialCommand: command })
}

/** 把文字放進 AI 輸入框：優先目前分頁，其次同連線最近的代理分頁 */
export function appendToComposer(connId: string | null, text: string): void {
  const { tabs, activeTabId } = get()
  const active = tabs.find((t) => t.id === activeTabId)
  let target: TerminalTab | undefined =
    active?.kind === 'terminal' && (!connId || active.connId === connId) ? active : undefined
  if (!target) {
    const cands = tabs.filter((t): t is TerminalTab => t.kind === 'terminal' && (!connId || t.connId === connId))
    target = cands.filter((t) => t.agentId).pop() ?? cands.pop()
  }
  if (!target) {
    toast(tt('沒有可用的終端機分頁，請先啟動 AI 代理'), 'warn')
    return
  }
  const id = target.id
  set((s) => {
    const prev = s.drafts[id] ?? ''
    const sep = prev && !prev.endsWith('\n') && !prev.endsWith(' ') ? ' ' : ''
    return { drafts: { ...s.drafts, [id]: prev + sep + text } }
  })
  updateTerm(id, { composerOpen: true })
  setActiveTab(id)
  toast(tt('已加入「{title}」的 AI 輸入框', { title: target.title }), 'success')
}

export function setDraft(tabId: string, text: string): void {
  set((s) => ({ drafts: { ...s.drafts, [tabId]: text } }))
}

// ---------------- 編輯器 ----------------

export async function openRemoteFile(connId: string, path: string, sudo = false): Promise<void> {
  const c = get().conns[connId]
  if (!c) return
  const existing = get().tabs.find(
    (t) => t.kind === 'editor' && t.source.type === 'remote' && t.source.connId === connId && t.source.path === path
  )
  if (existing) return setActiveTab(existing.id)
  try {
    let r
    try {
      r = await api.fs.read(connId, path, { sudo })
    } catch (e) {
      const code = errorCode(e)
      if (code === 'EACCES' && !sudo) {
        const ok = await dialogs.confirm({
          title: tt('權限不足'),
          message: tt('沒有讀取 {path} 的權限。要改用 sudo 開啟嗎？', { path }),
          okLabel: tt('以 sudo 開啟')
        })
        if (!ok) return
        sudo = true
        r = await api.fs.read(connId, path, { sudo: true })
      } else if (code === 'TOO_LARGE') {
        const ok = await dialogs.confirm({ title: tt('檔案很大'), message: tt('{v}。仍要開啟嗎？', { v: errorMessage(e).replace(/^\[\w+\]\s*/, '') }), okLabel: tt('仍要開啟') })
        if (!ok) return
        r = await api.fs.read(connId, path, { force: true })
      } else throw e
    }
    addTab({
      kind: 'editor',
      id: uid(),
      title: posix.basename(path),
      source: { type: 'remote', connId, profileId: c.profileId, path, sudo },
      encoding: r.encoding,
      initialContent: r.content,
      dirty: false,
      loadVersion: 0
    })
    if (r.encoding !== 'utf8') toast(tt('以 {v} 編碼開啟 {posix}', { v: r.encoding.toUpperCase(), posix: posix.basename(path) }), 'info')
  } catch (e) {
    toastError(e, tt('無法開啟 {posix}', { posix: posix.basename(path) }))
  }
}

export async function openLocalFile(): Promise<void> {
  try {
    const r = await api.local.open()
    if (!r) return
    const name = r.path.split(/[\\/]/).pop() ?? r.path
    addTab({
      kind: 'editor',
      id: uid(),
      title: name,
      source: { type: 'local', path: r.path },
      encoding: r.result.encoding,
      initialContent: r.result.content,
      dirty: false,
      loadVersion: 0
    })
  } catch (e) {
    toastError(e, tt('無法開啟檔案'))
  }
}

export async function reloadEditor(tabId: string): Promise<void> {
  const t = get().tabs.find((x) => x.id === tabId)
  if (!t || t.kind !== 'editor') return
  if (t.dirty && !(await dialogs.confirm({ title: tt('重新載入'), message: tt('放棄尚未儲存的變更並重新載入？'), danger: true, okLabel: tt('重新載入') })))
    return
  try {
    const r =
      t.source.type === 'remote'
        ? await api.fs.read(t.source.connId, t.source.path, { sudo: t.source.sudo, force: true })
        : await api.local.read(t.source.path)
    updateEditor(tabId, { initialContent: r.content, encoding: r.encoding, dirty: false, loadVersion: t.loadVersion + 1 })
  } catch (e) {
    toastError(e, tt('重新載入失敗'))
  }
}

/** 儲存編輯器內容；遠端權限不足時詢問是否改用 sudo */
export async function saveEditor(tabId: string, content: string): Promise<boolean> {
  const t = get().tabs.find((x) => x.id === tabId)
  if (!t || t.kind !== 'editor') return false
  try {
    if (t.source.type === 'local') {
      await api.local.write(t.source.path, content, t.encoding)
    } else {
      const src = t.source
      try {
        await api.fs.write(src.connId, src.path, content, t.encoding, src.sudo)
      } catch (e) {
        if (errorCode(e) !== 'EACCES' || src.sudo) throw e
        const ok = await dialogs.confirm({
          title: tt('權限不足'),
          message: tt('沒有寫入 {path} 的權限。要改用 sudo 儲存嗎？\n（會保留原檔案的擁有者與權限）', { path: src.path }),
          okLabel: tt('以 sudo 儲存')
        })
        if (!ok) return false
        await api.fs.write(src.connId, src.path, content, t.encoding, true)
        updateEditor(tabId, { source: { ...src, sudo: true } })
      }
    }
    updateEditor(tabId, { dirty: false })
    toast(tt('已儲存 {title}', { title: t.title }), 'success')
    return true
  } catch (e) {
    toastError(e, tt('儲存 {title} 失敗', { title: t.title }))
    return false
  }
}

export function setPanel(p: PanelId | null): void {
  set((s) => ({ panel: s.panel === p ? null : p }))
}

export function showPanel(p: PanelId): void {
  set({ panel: p })
}

export function setFocusConn(id: string | null): void {
  set({ focusConnId: id })
}

export function setFilesCwd(connId: string, dir: string): void {
  set((s) => ({ filesCwd: { ...s.filesCwd, [connId]: dir } }))
}
