import { spawn } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs'
import * as net from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import type { Duplex } from 'node:stream'
import type { X11Settings } from '@shared/types'
import { YtError } from './errors'
import { t } from '@shared/i18n'

/**
 * X11 轉送（與 OpenSSH -X／PuTTY 相同的作法）：
 *   1. 對遠端送出 x11-req，附上一組「假的」cookie；sshd 會用 xauth 把它寫進遠端的 ~/.Xauthority，並設定 DISPLAY。
 *   2. 遠端圖形程式連線時，sshd 開一條 x11 channel 回來。我們讀取 X 連線開頭的 setup 封包，
 *      確認 cookie 是我們發的（避免遠端其他使用者借用你的畫面），再換成本機 X 伺服器真正的 cookie（沒有就不帶）。
 *   3. 連到本機 X 伺服器（Windows：VcXsrv／Xming／X410；macOS：XQuartz；Linux：桌面本身），雙向轉送。
 * 本模組不依賴 Electron。
 */

export const X11_AUTH_PROTO = 'MIT-MAGIC-COOKIE-1'
const FAMILY_INTERNET = 0
const FAMILY_LOCAL = 256
const FAMILY_WILD = 65535
/** setup 封包最大長度（名稱與資料各最多 65535 位元組） */
const MAX_SETUP = 12 + 65536 * 2 + 8

export interface XDisplay {
  raw: string
  kind: 'unix' | 'tcp'
  /** unix socket 候選路徑，依序嘗試 */
  paths: string[]
  host: string
  port: number
  number: number
  screen: number
}

export interface XAuth {
  name: string
  data: Buffer
}

export interface XAuthEntry extends XAuth {
  family: number
  address: Buffer
  number: string
}

export interface PlatformEnv {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  home?: string
  hostname?: string
}

const pad4 = (n: number): number => (4 - (n % 4)) % 4

function isLoopback(host: string): boolean {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost'
}

// ---------------------------------------------------------------------------
// DISPLAY
// ---------------------------------------------------------------------------

/** 本機預設的 X 顯示：Windows 為 localhost:0.0（VcXsrv、Xming、X410 預設），其他系統讀 $DISPLAY */
export function defaultDisplay(o: PlatformEnv = {}): string {
  const platform = o.platform ?? process.platform
  const env = o.env ?? process.env
  const d = env.DISPLAY?.trim()
  if (d) return d
  return platform === 'win32' ? 'localhost:0.0' : ':0'
}

/** 解析 DISPLAY 字串：`:0`、`:0.1`、`unix:0`、`localhost:10.0`、`host:0`、XQuartz 的 `/private/tmp/…/org.xquartz:0` */
export function parseDisplay(raw: string, platform: NodeJS.Platform = process.platform): XDisplay {
  const s = raw.trim()
  const m = /^(.*):(\d+)(?:\.(\d+))?$/.exec(s)
  if (!m) throw new YtError('X11_DISPLAY', t('無法解析 X 顯示「{raw}」，格式例如 localhost:0.0 或 :0', { raw }))
  const number = Number(m[2])
  const screen = Number(m[3] ?? 0)
  if (number > 1000) throw new YtError('X11_DISPLAY', t('X 顯示編號不正確：{raw}', { raw }))
  let host = m[1]
  if (host.startsWith('/')) {
    // macOS launchd 提供的 socket 路徑（整串含 :0 就是檔名；有些版本要去掉 .screen）
    const paths = [...new Set([s, s.replace(/\.\d+$/, '')])]
    return { raw: s, kind: 'unix', paths, host: '', port: 0, number, screen }
  }
  if (host.endsWith('/unix')) host = ''
  if ((host === '' || host === 'unix') && platform !== 'win32') {
    const p = `/tmp/.X11-unix/X${number}`
    const paths = platform === 'linux' ? [p, '\0' + p] : [p]
    return { raw: s, kind: 'unix', paths, host: '', port: 0, number, screen }
  }
  if (host === '' || host === 'unix' || host === 'localhost') host = '127.0.0.1'
  host = host.replace(/^\[(.*)\]$/, '$1')
  return { raw: s, kind: 'tcp', paths: [], host, port: 6000 + number, number, screen }
}

export function describeDisplay(d: XDisplay): string {
  return d.kind === 'unix' ? d.paths[0] : `${d.host.includes(':') ? `[${d.host}]` : d.host}:${d.port}`
}

function connectOnce(opts: net.NetConnectOpts, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(opts)
    const timer = setTimeout(() => {
      sock.destroy()
      reject(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }))
    }, timeoutMs)
    sock.once('connect', () => {
      clearTimeout(timer)
      sock.removeAllListeners('error')
      sock.setNoDelay(true)
      resolve(sock)
    })
    sock.once('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
  })
}

/** 連到本機 X 伺服器；失敗時丟出 YtError（code 屬性保留系統錯誤碼，供自動啟動判斷） */
export async function connectDisplay(d: XDisplay, timeoutMs = 3000): Promise<net.Socket> {
  let last: (Error & { code?: string }) | undefined
  if (d.kind === 'unix') {
    for (const p of d.paths) {
      try {
        return await connectOnce({ path: p }, timeoutMs)
      } catch (e) {
        // 後面的候選（抽象 socket）失敗時，保留第一個（檔案路徑）的錯誤比較好懂
        last ??= e as Error & { code?: string }
      }
    }
  } else {
    try {
      return await connectOnce({ host: d.host, port: d.port }, timeoutMs)
    } catch (e) {
      last = e as Error & { code?: string }
    }
  }
  const code = last?.code ?? 'ERROR'
  const why =
    code === 'ECONNREFUSED' || code === 'ENOENT'
      ? t('X 伺服器沒有在執行')
      : code === 'ETIMEDOUT'
        ? t('連線逾時')
        : code === 'EACCES'
          ? t('沒有權限')
          : (last?.message ?? code)
  throw Object.assign(new YtError('X11_LOCAL', t('無法連線到本機 X 伺服器 {describeDisplay}（{why}）', { describeDisplay: describeDisplay(d), why })), { sysCode: code })
}

// ---------------------------------------------------------------------------
// Xauthority
// ---------------------------------------------------------------------------

export function xauthorityPath(o: PlatformEnv = {}): string {
  const env = o.env ?? process.env
  return env.XAUTHORITY?.trim() || path.join(o.home ?? os.homedir(), '.Xauthority')
}

/** 解析 Xauthority 二進位檔：family(2) address number name data，各欄位前綴 2 位元組大端長度 */
export function parseXauthority(buf: Buffer): XAuthEntry[] {
  const out: XAuthEntry[] = []
  let o = 0
  const field = (): Buffer => {
    if (o + 2 > buf.length) throw new RangeError('eof')
    const n = buf.readUInt16BE(o)
    o += 2
    if (o + n > buf.length) throw new RangeError('eof')
    const b = buf.subarray(o, o + n)
    o += n
    return b
  }
  try {
    while (o + 2 <= buf.length) {
      const family = buf.readUInt16BE(o)
      o += 2
      const address = Buffer.from(field())
      const number = field().toString('latin1')
      const name = field().toString('latin1')
      const data = Buffer.from(field())
      out.push({ family, address, number, name, data })
    }
  } catch {
    /* 檔案結尾不完整：保留已解析的部分 */
  }
  return out
}

/** 依 xauth 的比對規則找出本機顯示的 cookie：本機名稱 > 萬用 > 其他 */
export function findAuth(entries: XAuthEntry[], d: XDisplay, hostname = os.hostname()): XAuth | null {
  const short = (h: string): string => h.split('.')[0].toLowerCase()
  const local = d.kind === 'unix' || isLoopback(d.host)
  let best: { e: XAuthEntry; score: number } | null = null
  for (const e of entries) {
    if (e.name !== X11_AUTH_PROTO || e.data.length === 0) continue
    if (e.number !== String(d.number) && e.number !== '') continue
    let score = 0
    if (e.family === FAMILY_WILD) score = 2
    else if (e.family === FAMILY_LOCAL) score = local ? (short(e.address.toString('latin1')) === short(hostname) ? 4 : 1) : 0
    else if (e.family === FAMILY_INTERNET && e.address.length === 4) {
      const ip = [...e.address].join('.')
      score = (d.kind === 'tcp' && ip === d.host) || (local && ip === '127.0.0.1') ? 3 : 0
    }
    if (score && e.number === String(d.number)) score += 0.5
    if (score > (best?.score ?? 0)) best = { e, score }
  }
  return best ? { name: best.e.name, data: best.e.data } : null
}

export function readLocalAuth(d: XDisplay, file?: string, o: PlatformEnv = {}): XAuth | null {
  try {
    const buf = fs.readFileSync(file?.trim() || xauthorityPath(o))
    return findAuth(parseXauthority(buf), d, o.hostname)
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// X 連線 setup 封包
// ---------------------------------------------------------------------------

export type SetupParse =
  | { status: 'need' }
  | { status: 'bad'; reason: string }
  | { status: 'ok'; le: boolean; major: number; minor: number; authName: string; authData: Buffer; length: number }

export function parseSetup(buf: Buffer): SetupParse {
  if (buf.length < 12) return { status: 'need' }
  const bo = buf[0]
  if (bo !== 0x42 && bo !== 0x6c) return { status: 'bad', reason: 'Bad X11 byte order' }
  const le = bo === 0x6c
  const u16 = (o: number): number => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o))
  const n = u16(6)
  const d = u16(8)
  const nameEnd = 12 + n
  const dataStart = nameEnd + pad4(n)
  const length = dataStart + d + pad4(d)
  if (buf.length < length) return { status: 'need' }
  return {
    status: 'ok',
    le,
    major: u16(2),
    minor: u16(4),
    authName: buf.toString('latin1', 12, nameEnd),
    authData: buf.subarray(dataStart, dataStart + d),
    length
  }
}

export function buildSetup(le: boolean, major: number, minor: number, auth: XAuth | null): Buffer {
  const name = Buffer.from(auth?.name ?? '', 'latin1')
  const data = auth?.data ?? Buffer.alloc(0)
  const b = Buffer.alloc(12 + name.length + pad4(name.length) + data.length + pad4(data.length))
  const w16 = (o: number, v: number): void => void (le ? b.writeUInt16LE(v, o) : b.writeUInt16BE(v, o))
  b[0] = le ? 0x6c : 0x42
  w16(2, major)
  w16(4, minor)
  w16(6, name.length)
  w16(8, data.length)
  name.copy(b, 12)
  data.copy(b, 12 + name.length + pad4(name.length))
  return b
}

/** X 協定的「連線失敗」回覆，遠端程式會印出 reason（例如 Xlib: … refused by server） */
export function failedReply(le: boolean, reason: string): Buffer {
  const r = Buffer.from(reason, 'latin1').subarray(0, 255)
  const p = pad4(r.length)
  const b = Buffer.alloc(8 + r.length + p)
  const w16 = (o: number, v: number): void => void (le ? b.writeUInt16LE(v, o) : b.writeUInt16BE(v, o))
  b[0] = 0
  b[1] = r.length
  w16(2, 11)
  w16(4, 0)
  w16(6, (r.length + p) / 4)
  r.copy(b, 8)
  return b
}

export type RewriteResult = { status: 'need' } | { status: 'reject'; le: boolean; reason: string } | { status: 'ok'; out: Buffer }

/** 檢查遠端送來的 cookie 是否為我們發的，並換成本機真正的 cookie；out 包含 setup 之後已收到的資料 */
export function rewriteSetup(buf: Buffer, fakeCookie: Buffer, real: XAuth | null): RewriteResult {
  const p = parseSetup(buf)
  if (p.status === 'need') return p
  if (p.status === 'bad') return { status: 'reject', le: true, reason: p.reason }
  if (p.authName !== X11_AUTH_PROTO || p.authData.length !== fakeCookie.length || !timingSafeEqual(p.authData, fakeCookie))
    return { status: 'reject', le: p.le, reason: 'YuntechTTY: X11 connection rejected because of wrong authentication' }
  return { status: 'ok', out: Buffer.concat([buildSetup(p.le, p.major, p.minor, real), buf.subarray(p.length)]) }
}

// ---------------------------------------------------------------------------
// 測試本機 X 伺服器
// ---------------------------------------------------------------------------

export interface XProbe {
  ok: boolean
  display: string
  target: string
  message: string
  vendor?: string
  release?: number
  width?: number
  height?: number
  usedCookie: boolean
}

function localHint(platform: NodeJS.Platform): string {
  if (platform === 'win32') return t('請先啟動 X 伺服器：VcXsrv（XLaunch）、Xming 或 X410。尚未安裝可執行 winget install marha.VcXsrv')
  if (platform === 'darwin') return t('請先開啟 XQuartz；尚未安裝可執行 brew install --cask xquartz')
  return t('請確認 DISPLAY 設定（桌面環境通常為 :0）')
}

function authHint(platform: NodeJS.Platform, xauth: string): string {
  if (platform === 'win32') return t('請在 XLaunch 勾選「Disable access control」，或在設定中指定 X 伺服器使用的 Xauthority 檔案')
  return t('請確認 Xauthority 檔案（目前讀取：{xauth}）', { xauth })
}

/** 連到本機 X 伺服器做一次 X 協定握手，回報廠商與螢幕大小，或拒絕的原因 */
export async function probeXServer(cfg: Partial<X11Settings>, o: PlatformEnv & { timeoutMs?: number } = {}): Promise<XProbe> {
  const platform = o.platform ?? process.platform
  const display = cfg.display?.trim() || defaultDisplay(o)
  let d: XDisplay
  try {
    d = parseDisplay(display, platform)
  } catch (e) {
    return { ok: false, display, target: display, message: (e as Error).message.replace(/^\[\w+\]\s*/, ''), usedCookie: false }
  }
  const target = describeDisplay(d)
  const xauthFile = cfg.xauthority?.trim() || xauthorityPath(o)
  const auth = readLocalAuth(d, xauthFile, o)
  let sock: net.Socket
  try {
    sock = await connectDisplay(d, o.timeoutMs ?? 3000)
  } catch (e) {
    return { ok: false, display, target, message: `${(e as Error).message.replace(/^\[\w+\]\s*/, '')}。${localHint(platform)}`, usedCookie: !!auth }
  }
  try {
    const reply = await new Promise<Buffer>((resolve, reject) => {
      let buf = Buffer.alloc(0)
      const timer = setTimeout(() => reject(new Error(t('X 伺服器沒有回應'))), o.timeoutMs ?? 3000)
      sock.on('data', (c: Buffer) => {
        buf = Buffer.concat([buf, c])
        if (buf.length >= 8 && buf.length >= 8 + buf.readUInt16LE(6) * 4) {
          clearTimeout(timer)
          resolve(buf)
        } else if (buf.length > 4 * 1024 * 1024) {
          clearTimeout(timer)
          resolve(buf)
        }
      })
      sock.on('error', (e) => {
        clearTimeout(timer)
        reject(e)
      })
      sock.on('close', () => {
        clearTimeout(timer)
        if (buf.length >= 8) resolve(buf)
        else reject(new Error(t('X 伺服器關閉了連線')))
      })
      sock.write(buildSetup(true, 11, 0, auth))
    })
    if (reply[0] !== 1) {
      const len = reply[0] === 0 ? reply[1] : reply.readUInt16LE(6) * 4
      const reason = reply.toString('latin1', 8, 8 + len).replace(/\0+$/, '').trim() || t('（未說明原因）')
      return { ok: false, display, target, message: t('X 伺服器拒絕連線：{reason}。{authHint}', { reason, authHint: authHint(platform, xauthFile) }), usedCookie: !!auth }
    }
    const v = reply.readUInt16LE(24)
    const nScreens = reply[28]
    const nFormats = reply[29]
    const vendor = reply.toString('latin1', 40, 40 + v)
    const scr = 40 + v + pad4(v) + 8 * nFormats
    const r: XProbe = { ok: true, display, target, message: '', vendor, release: reply.readUInt32LE(8), usedCookie: !!auth }
    if (nScreens > 0 && reply.length >= scr + 24) {
      r.width = reply.readUInt16LE(scr + 20)
      r.height = reply.readUInt16LE(scr + 22)
    }
    r.message = t('已連線到 {v}（{target}{v2}{v3}）', { v: vendor || t('X 伺服器'), target, v2: r.width ? t('，螢幕 {width}×{height}', { width: r.width, height: r.height }) : '', v3: auth ? t('，使用 Xauthority 金鑰') : '' })
    return r
  } catch (e) {
    return { ok: false, display, target, message: t('X 伺服器握手失敗：{message}', { message: (e as Error).message }), usedCookie: !!auth }
  } finally {
    sock.destroy()
  }
}

// ---------------------------------------------------------------------------
// 啟動本機 X 伺服器（Windows：VcXsrv／Xming；macOS：XQuartz）
// ---------------------------------------------------------------------------

export interface LocalXServer {
  name: string
  path: string
  command: string
  args(displayNumber: number): string[]
}

export function findLocalXServer(o: PlatformEnv & { exists?: (p: string) => boolean } = {}): LocalXServer | null {
  const platform = o.platform ?? process.platform
  const env = o.env ?? process.env
  const exists = o.exists ?? ((p: string) => fs.existsSync(p))
  if (platform === 'win32') {
    const roots = [...new Set([env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)'], 'C:\\Program Files', 'C:\\Program Files (x86)'].filter(Boolean))] as string[]
    for (const root of roots) {
      const vcx = path.win32.join(root, 'VcXsrv', 'vcxsrv.exe')
      if (exists(vcx)) return { name: 'VcXsrv', path: vcx, command: vcx, args: (n) => [`:${n}`, '-multiwindow', '-clipboard', '-wgl'] }
    }
    for (const root of roots) {
      const xming = path.win32.join(root, 'Xming', 'Xming.exe')
      if (exists(xming)) return { name: 'Xming', path: xming, command: xming, args: (n) => [`:${n}`, '-multiwindow', '-clipboard'] }
    }
    return null
  }
  if (platform === 'darwin') {
    for (const app of ['/Applications/Utilities/XQuartz.app', '/Applications/XQuartz.app'])
      if (exists(app)) return { name: 'XQuartz', path: app, command: 'open', args: () => ['-a', app] }
    return null
  }
  return null
}

/** 啟動本機 X 伺服器並等待可以連線（最多 15 秒）；已在執行則直接回傳 */
export async function startLocalXServer(
  cfg: Partial<X11Settings>,
  o: PlatformEnv & { spawnFn?: typeof spawn; waitMs?: number } = {}
): Promise<{ started: string | null }> {
  const platform = o.platform ?? process.platform
  const d = parseDisplay(cfg.display?.trim() || defaultDisplay(o), platform)
  try {
    ;(await connectDisplay(d, 800)).destroy()
    return { started: null }
  } catch {
    /* 沒有在執行，往下啟動 */
  }
  const srv = findLocalXServer(o)
  if (!srv) throw new YtError('X11_NOSERVER', t('找不到可自動啟動的 X 伺服器。{localHint}', { localHint: localHint(platform) }))
  if (d.kind === 'tcp' && !isLoopback(d.host)) throw new YtError('X11_DISPLAY', t('X 顯示 {raw} 不在本機，無法自動啟動', { raw: d.raw }))
  const child = (o.spawnFn ?? spawn)(srv.command, srv.args(d.number), { detached: true, stdio: 'ignore', windowsHide: false })
  child.on('error', () => undefined)
  child.unref()
  const deadline = Date.now() + (o.waitMs ?? 15000)
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 300))
    try {
      ;(await connectDisplay(d, 800)).destroy()
      return { started: srv.name }
    } catch {
      /* 繼續等 */
    }
  }
  throw new YtError('X11_START', t('已嘗試啟動 {name}，但無法連線到 {describeDisplay}', { name: srv.name, describeDisplay: describeDisplay(d) }))
}

// ---------------------------------------------------------------------------
// 每條 SSH 連線一個轉送器
// ---------------------------------------------------------------------------

export interface X11ForwardStatus {
  /** 目前開著的 X 連線（大致等於遠端開著的視窗程式數） */
  active: number
  total: number
  /** cookie 不符而被拒絕的連線 */
  rejected: number
  lastError?: string
}

/** 處理遠端回連的 x11 channel：驗證 cookie → 換成本機 cookie → 連到本機 X 伺服器 */
export class X11Forwarder extends EventEmitter {
  /** 給遠端的假 cookie（每條連線各自隨機產生） */
  readonly cookie = randomBytes(16)
  private active = 0
  private total = 0
  private rejected = 0
  private lastError?: string
  private starting: Promise<unknown> | null = null

  constructor(
    private getConfig: () => Partial<X11Settings>,
    private o: PlatformEnv = {}
  ) {
    super()
  }

  display(): string {
    return this.getConfig().display?.trim() || defaultDisplay(this.o)
  }

  /** ssh2 的 x11 選項（shell／exec 都使用） */
  requestOptions(): { single: boolean; protocol: string; cookie: Buffer; screen: number } {
    let screen = 0
    try {
      screen = parseDisplay(this.display(), this.o.platform).screen
    } catch {
      /* 設定錯誤時於連線時回報 */
    }
    return { single: false, protocol: X11_AUTH_PROTO, cookie: this.cookie, screen }
  }

  status(): X11ForwardStatus {
    return { active: this.active, total: this.total, rejected: this.rejected, lastError: this.lastError }
  }

  setError(msg: string | undefined): void {
    this.lastError = msg
    this.emit('change')
  }

  private async connectLocal(d: XDisplay): Promise<net.Socket> {
    try {
      return await connectDisplay(d)
    } catch (e) {
      const code = (e as { sysCode?: string }).sysCode
      const cfg = this.getConfig()
      if (cfg.autoStart === false || !['ECONNREFUSED', 'ENOENT', 'ETIMEDOUT'].includes(code ?? '') || !findLocalXServer(this.o)) throw e
      this.starting ??= startLocalXServer(cfg, this.o).finally(() => (this.starting = null))
      await this.starting
      return connectDisplay(d)
    }
  }

  handle(accept: () => Duplex): void {
    const ch = accept() as Duplex & { close?: () => void }
    this.total++
    this.active++
    this.emit('change')
    let closed = false
    let local: net.Socket | null = null
    const finish = (): void => {
      if (closed) return
      closed = true
      clearTimeout(timer)
      local?.destroy()
      this.active--
      this.emit('change')
    }
    const refuse = (le: boolean, reason: string): void => {
      ch.end(failedReply(le, reason))
      setTimeout(() => ch.close?.(), 2000).unref?.()
    }
    ch.on('close', finish)
    ch.on('error', () => finish())
    const timer = setTimeout(() => ch.close?.(), 15000)
    let buf = Buffer.alloc(0)
    const onData = (chunk: Buffer): void => {
      buf = Buffer.concat([buf, chunk])
      let d: XDisplay
      try {
        d = parseDisplay(this.display(), this.o.platform)
      } catch (e) {
        ch.removeListener('data', onData)
        this.setError((e as Error).message.replace(/^\[\w+\]\s*/, ''))
        return refuse(true, 'YuntechTTY: invalid local DISPLAY setting')
      }
      const r = rewriteSetup(buf, this.cookie, readLocalAuth(d, this.getConfig().xauthority, this.o))
      if (r.status === 'need') {
        if (buf.length > MAX_SETUP) {
          ch.removeListener('data', onData)
          refuse(true, 'YuntechTTY: X11 setup too large')
        }
        return
      }
      ch.removeListener('data', onData)
      clearTimeout(timer)
      if (r.status === 'reject') {
        this.rejected++
        this.setError(t('已拒絕一個 cookie 不符的 X11 連線（可能是遠端其他使用者嘗試使用你的畫面）'))
        return refuse(r.le, r.reason)
      }
      ch.pause()
      this.connectLocal(d)
        .then((sock) => {
          if (closed) return sock.destroy()
          local = sock
          if (this.lastError) this.setError(undefined)
          sock.write(r.out)
          sock.on('error', () => ch.close?.())
          sock.on('close', () => ch.close?.())
          ch.pipe(sock)
          sock.pipe(ch)
          ch.resume()
        })
        .catch((e) => {
          this.setError((e as Error).message.replace(/^\[\w+\]\s*/, ''))
          const le = buf[0] === 0x6c
          refuse(le, `YuntechTTY: cannot connect to local X server (${describeDisplay(d)}). Start VcXsrv/XQuartz first.`)
        })
    }
    ch.on('data', onData)
  }
}
