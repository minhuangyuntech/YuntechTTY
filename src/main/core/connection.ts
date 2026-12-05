import { EventEmitter } from 'node:events'
import * as fs from 'node:fs'
import * as net from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  Client,
  utils,
  type AnyAuthMethod,
  type AuthHandlerMiddleware,
  type AuthenticationType,
  type ClientChannel,
  type ConnectConfig,
  type SFTPWrapper
} from 'ssh2'
import { shq } from '@shared/shell'
import type { AuthMethod, ConnStatus, HostKeyDecision, SecretAnswer, X11Settings } from '@shared/types'
import { YtError, toYtError } from './errors'
import { checkOpenSshKnownHosts, fingerprintOf, keyTypeOf } from './hostkeys'
import { X11Forwarder } from './x11'
import { t as tt, tk } from '@shared/i18n'

export const X11_REFUSED_MSG =
  tk('伺服器拒絕 X11 轉送：遠端 sshd 沒有開啟 X11Forwarding，或沒有安裝 xauth（可在「工具 → X11 圖形程式 → 診斷」檢查）')

export interface UiBridge {
  verifyHostKey(info: {
    host: string
    port: number
    keyType: string
    fingerprint: string
    status: 'unknown' | 'changed'
    oldFingerprint?: string
    source?: string
  }): Promise<HostKeyDecision>
  askSecret(req: {
    title: string
    message: string
    allowRemember: boolean
    error?: string
    rememberLabel?: string
  }): Promise<SecretAnswer | null>
  askKbdInt(req: {
    title: string
    instructions: string
    prompts: { prompt: string; echo: boolean }[]
  }): Promise<string[] | null>
  confirm(req: { title: string; message: string; danger?: boolean; okLabel?: string }): Promise<boolean>
}

export interface KnownHostEntry {
  keyType: string
  key: string
  fingerprint: string
  addedAt: number
}

export interface KnownHostsStore {
  get(id: string): KnownHostEntry | undefined
  set(id: string, v: KnownHostEntry): void
}

export interface ConnectParams {
  title: string
  host: string
  port: number
  username: string
  auth: AuthMethod
  keyPath?: string
  password?: string
  passphrase?: string
  sudoPassword?: string
  sudoUseLoginPassword: boolean
  keepaliveSec?: number
  jump?: ConnectParams
  /** 終端機開啟 X11 轉送 */
  x11?: boolean
}

export interface ConnectionHooks {
  ui: UiBridge
  knownHosts: KnownHostsStore
  /** 使用者勾選「記住」且驗證成功時呼叫 */
  remember?(kind: 'password' | 'passphrase' | 'sudo', value: string): void
  readOpenSshKnownHosts?(): string | null
  /** 測試用：覆寫預設私鑰搜尋目錄 */
  sshDir?: string
  /** 測試用：不使用 ssh-agent */
  disableAgent?: boolean
  /** 本機 X11 設定（顯示、Xauthority、自動啟動） */
  x11Config?(): Partial<X11Settings>
  debug?(msg: string): void
}

export interface ExecOptions {
  /** 對這個 channel 開啟 X11 轉送 */
  x11?: boolean
  /** 不占用同時執行數上限（長時間執行的圖形程式） */
  noSlot?: boolean
  timeoutMs?: number
  maxBytes?: number
  onStdout?(d: Buffer): void
  onStderr?(d: Buffer): void
  /** 回呼時取得 channel，可寫入 stdin */
  onChannel?(ch: ClientChannel): void
  /** 是否收集 stdout（有 onStdout 時預設不收集） */
  collect?: boolean
}

export interface ExecOutput {
  code: number | null
  signal?: string
  stdout: Buffer
  stderr: Buffer
}

class Semaphore {
  private waiters: (() => void)[] = []
  constructor(private n: number) {}
  async acquire(): Promise<() => void> {
    if (this.n > 0) {
      this.n--
      return () => this.release()
    }
    await new Promise<void>((r) => this.waiters.push(r))
    return () => this.release()
  }
  private release(): void {
    const w = this.waiters.shift()
    if (w) w()
    else this.n++
  }
}

const SUDO_MARK = '__YTTY_SUDO_PROMPT__'

function findAgent(explicit: boolean): string | null {
  if (process.platform === 'win32') {
    const pipe = '\\\\.\\pipe\\openssh-ssh-agent'
    try {
      if (fs.existsSync(pipe)) return pipe
    } catch {
      /* ignore */
    }
    return explicit ? 'pageant' : null
  }
  return process.env.SSH_AUTH_SOCK || null
}

function tcpConnect(host: string, port: number, ms: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port })
    const t = setTimeout(() => {
      s.destroy()
      reject(new YtError('TIMEOUT', tt('連線到 {host}:{port} 逾時', { host, port })))
    }, ms)
    s.once('connect', () => {
      clearTimeout(t)
      s.setNoDelay(true)
      resolve(s)
    })
    s.once('error', (e) => {
      clearTimeout(t)
      reject(e)
    })
  })
}

type AuthStep =
  | { kind: 'agent'; agent: string }
  | { kind: 'key'; path: string; explicit: boolean }
  | { kind: 'password' }
  | { kind: 'kbd' }

/**
 * 一條 SSH 連線。終端機、SFTP、exec、連接埠轉送都共用這條連線（多工 channel）。
 * 本類別不依賴 Electron，可直接在 Node 中測試。
 */
export class SshConnection extends EventEmitter {
  client: Client | null = null
  /** 互動式登入 shell 的 PATH（偵測代理時取得並快取；null 表示取不到） */
  interactivePath?: string | null
  status: ConnStatus = 'disconnected'
  error?: string
  homeDir?: string
  readonly x11: X11Forwarder
  /** 伺服器拒絕 X11 轉送後，本次連線的終端機不再要求 */
  x11Refused = false
  private sftpP: Promise<SFTPWrapper> | null = null
  private jumpConn?: SshConnection
  private execSlots = new Semaphore(4)
  private canceled = false
  private hostRejected = false
  // 密碼狀態（只在記憶體）
  private loginPassword?: string
  private pendingPassword?: string
  private pendingPasswordRemember = false
  private sudoPassword?: string
  private sudoFailedSaved = false
  private sudoFailedLogin = false
  private sudoLastFailed = false
  private sudoRememberValue?: string

  constructor(
    public readonly id: string,
    public params: ConnectParams,
    public readonly hooks: ConnectionHooks
  ) {
    super()
    this.x11 = new X11Forwarder(() => hooks.x11Config?.() ?? {})
    this.x11.on('change', () => this.emit('x11'))
  }

  get sudoCached(): boolean {
    return !!this.sudoPassword
  }

  private setStatus(s: ConnStatus, error?: string): void {
    this.status = s
    this.error = error
    this.emit('status', s, error)
  }

  async connect(): Promise<void> {
    if (this.status === 'connecting' || this.status === 'connected') return
    this.canceled = false
    this.hostRejected = false
    this.x11Refused = false
    this.setStatus('connecting')
    try {
      const sock = await this.openSocket()
      const client = new Client()
      this.client = client
      let ready = false
      let lastErr: Error | undefined
      await new Promise<void>((resolve, reject) => {
        client.on('ready', () => {
          ready = true
          resolve()
        })
        client.on('error', (err) => {
          lastErr = err
          if (!ready) reject(err)
        })
        client.on('close', () => {
          if (!ready) reject(lastErr ?? new YtError('CLOSED', tt('連線在完成驗證前被關閉')))
          else this.handleClose(lastErr)
        })
        // 只有要求過 X11 的 channel 才會收到回連（ssh2 會自動拒絕其他的）
        client.on('x11', (_info, accept) => this.x11.handle(accept))
        client.connect(this.buildConfig(sock))
      })
      // 驗證成功：確認密碼
      if (this.pendingPassword !== undefined) {
        this.loginPassword = this.pendingPassword
        if (this.pendingPasswordRemember) this.hooks.remember?.('password', this.pendingPassword)
      }
      this.pendingPassword = undefined
      try {
        this.homeDir = await this.realpath('.')
      } catch {
        this.homeDir = undefined
      }
      this.setStatus('connected')
    } catch (e) {
      const err = this.canceled
        ? new YtError('CANCELED', tt('已取消連線'))
        : this.hostRejected
          ? new YtError('HOSTKEY', tt('已拒絕主機金鑰，連線中止'))
          : toYtError(e, tt('連線失敗'))
      this.cleanup()
      this.setStatus('error', err.message.replace(/^\[\w+\]\s*/, ''))
      throw err
    }
  }

  private async openSocket(): Promise<net.Socket | ClientChannel> {
    const p = this.params
    if (p.jump) {
      this.jumpConn = new SshConnection(this.id + ':jump', p.jump, this.hooks)
      await this.jumpConn.connect()
      this.jumpConn.on('closed', () => this.close())
      return this.jumpConn.forwardOut(p.host, p.port)
    }
    return tcpConnect(p.host, p.port, 15000)
  }

  private buildConfig(sock: net.Socket | ClientChannel): ConnectConfig {
    const p = this.params
    return {
      sock: sock as unknown as ConnectConfig['sock'],
      host: p.host,
      port: p.port,
      username: p.username,
      // 使用者可能需要時間輸入密碼、確認指紋，因此放寬交握時間
      readyTimeout: 10 * 60_000,
      keepaliveInterval: Math.max(5, p.keepaliveSec ?? 30) * 1000,
      keepaliveCountMax: 4,
      tryKeyboard: true,
      hostVerifier: (key: Buffer, verify: (ok: boolean) => void) => {
        this.verifyHost(key).then(verify, () => verify(false))
      },
      authHandler: this.makeAuthHandler(),
      debug: this.hooks.debug
    } as ConnectConfig
  }

  private async verifyHost(key: Buffer): Promise<boolean> {
    const { host, port } = this.params
    const id = `${host}:${port}`
    const fp = fingerprintOf(key)
    const keyType = keyTypeOf(key)
    const b64 = key.toString('base64')
    const known = this.hooks.knownHosts.get(id)
    let decision: HostKeyDecision | undefined
    if (known) {
      if (known.key === b64) return true
      decision = await this.hooks.ui.verifyHostKey({
        host,
        port,
        keyType,
        fingerprint: fp,
        status: 'changed',
        oldFingerprint: known.fingerprint
      })
    } else {
      const content = this.hooks.readOpenSshKnownHosts?.()
      if (content) {
        const r = checkOpenSshKnownHosts(content, host, port, key)
        if (r.status === 'match') {
          this.hooks.knownHosts.set(id, { keyType, key: b64, fingerprint: fp, addedAt: Date.now() })
          return true
        }
        if (r.status === 'mismatch') {
          decision = await this.hooks.ui.verifyHostKey({
            host,
            port,
            keyType,
            fingerprint: fp,
            status: 'changed',
            oldFingerprint: r.oldFingerprint,
            source: 'OpenSSH known_hosts'
          })
        }
      }
      if (!decision)
        decision = await this.hooks.ui.verifyHostKey({ host, port, keyType, fingerprint: fp, status: 'unknown' })
    }
    if (decision === 'save') this.hooks.knownHosts.set(id, { keyType, key: b64, fingerprint: fp, addedAt: Date.now() })
    if (decision === 'reject' || !decision) {
      this.hostRejected = true
      return false
    }
    return true
  }

  private makeAuthHandler(): AuthHandlerMiddleware {
    const p = this.params
    const steps: AuthStep[] = []
    if (!this.hooks.disableAgent && (p.auth === 'auto' || p.auth === 'agent')) {
      const agent = findAgent(p.auth === 'agent')
      if (agent) steps.push({ kind: 'agent', agent })
    }
    if ((p.auth === 'key' || p.auth === 'auto') && p.keyPath) steps.push({ kind: 'key', path: p.keyPath, explicit: true })
    if (p.auth === 'auto') {
      const dir = this.hooks.sshDir ?? path.join(os.homedir(), '.ssh')
      for (const name of ['id_ed25519', 'id_ecdsa', 'id_rsa']) {
        const f = path.join(dir, name)
        if (f !== p.keyPath && fs.existsSync(f)) steps.push({ kind: 'key', path: f, explicit: false })
      }
    }
    steps.push({ kind: 'password' }, { kind: 'kbd' })

    let i = 0
    let passwordTries = 0
    const allowed = (s: AuthStep, left: AuthenticationType[] | null | undefined): boolean => {
      if (!left || !left.length) return true
      if (s.kind === 'agent' || s.kind === 'key') return left.includes('publickey')
      if (s.kind === 'password') return left.includes('password')
      return left.includes('keyboard-interactive')
    }

    let triedNone = false
    return (authsLeft, _partial, next) => {
      // 第一次呼叫時還不知道伺服器允許哪些方式：先送 none 取得清單（與 OpenSSH 相同），避免多問一次密碼
      if (!authsLeft && !triedNone) {
        triedNone = true
        next({ type: 'none', username: p.username })
        return undefined as unknown as void
      }
      void (async () => {
        while (i < steps.length) {
          const s = steps[i]
          if (!allowed(s, authsLeft)) {
            i++
            continue
          }
          if (s.kind === 'password') {
            if (passwordTries >= 3) {
              i++
              continue
            }
            const pw = await this.obtainLoginPassword(passwordTries)
            passwordTries++
            if (pw === null) {
              this.canceled = true
              return next(false as unknown as AnyAuthMethod)
            }
            this.pendingPassword = pw
            return next({ type: 'password', username: p.username, password: pw })
          }
          i++
          if (s.kind === 'agent') return next({ type: 'agent', username: p.username, agent: s.agent })
          if (s.kind === 'key') {
            const m = await this.loadKey(s.path, s.explicit)
            if (m) return next(m)
            continue
          }
          if (s.kind === 'kbd') return next(this.kbdMethod())
        }
        next(false as unknown as AnyAuthMethod)
      })().catch((e) => {
        this.hooks.debug?.(`auth error: ${e}`)
        this.authError = e
        next(false as unknown as AnyAuthMethod)
      })
      return undefined as unknown as void
    }
  }

  authError?: unknown

  private async obtainLoginPassword(tryIndex: number): Promise<string | null> {
    const p = this.params
    if (tryIndex === 0 && p.password) return p.password
    const ans = await this.hooks.ui.askSecret({
      title: tt('登入密碼'),
      message: tt('{username}@{host} 的密碼', { username: p.username, host: p.host }),
      allowRemember: true,
      rememberLabel: tt('記住密碼（以作業系統金鑰加密儲存）'),
      error: tryIndex > 0 ? tt('密碼錯誤或驗證失敗，請再試一次') : undefined
    })
    if (!ans) return null
    this.pendingPasswordRemember = ans.remember
    return ans.value
  }

  private async loadKey(file: string, explicit: boolean): Promise<AnyAuthMethod | null> {
    let data: Buffer
    try {
      data = await fs.promises.readFile(file)
    } catch (e) {
      if (explicit) throw new YtError('BADKEY', tt('無法讀取私鑰檔 {file}：{message}', { file, message: (e as Error).message }))
      return null
    }
    if (data.toString('latin1', 0, 40).startsWith('PuTTY-User-Key-File-3')) {
      if (explicit)
        throw new YtError(
          'PPK3',
          tt('PuTTY PPK v3 格式金鑰不支援。請用 PuTTYgen 開啟後選「Conversions → Export OpenSSH key」另存再使用。')
        )
      return null
    }
    let passphrase = explicit ? this.params.passphrase : undefined
    for (let t = 0; t < 4; t++) {
      const parsed = utils.parseKey(data, passphrase)
      if (!(parsed instanceof Error)) {
        return { type: 'publickey', username: this.params.username, key: data, passphrase }
      }
      if (/encrypt|passphrase|decrypt|bad/i.test(parsed.message)) {
        const ans = await this.hooks.ui.askSecret({
          title: tt('私鑰密碼片語'),
          message: tt('請輸入私鑰 {path} 的密碼片語', { path: path.basename(file) }),
          allowRemember: explicit,
          rememberLabel: tt('記住密碼片語（加密儲存）'),
          error: t > 0 || passphrase ? tt('密碼片語錯誤') : undefined
        })
        if (!ans) return null
        passphrase = ans.value
        const ok = !(utils.parseKey(data, passphrase) instanceof Error)
        if (ok && ans.remember) this.hooks.remember?.('passphrase', passphrase)
        continue
      }
      if (explicit) throw new YtError('BADKEY', tt('無法解析私鑰：{message}', { message: parsed.message }))
      return null
    }
    return null
  }

  private kbdMethod(): AnyAuthMethod {
    let autoUsed = false
    return {
      type: 'keyboard-interactive',
      username: this.params.username,
      prompt: (name, instructions, _lang, prompts, finish) => {
        if (!prompts.length) return finish([])
        const candidate = this.pendingPassword ?? this.params.password
        if (
          prompts.length === 1 &&
          !prompts[0].echo &&
          /password|密碼/i.test(prompts[0].prompt) &&
          candidate &&
          !autoUsed
        ) {
          autoUsed = true
          return finish([candidate])
        }
        this.hooks.ui
          .askKbdInt({
            title: name || tt('{username}@{host} 驗證', { username: this.params.username, host: this.params.host }),
            instructions: instructions || '',
            prompts: prompts.map((x) => ({ prompt: x.prompt, echo: !!x.echo }))
          })
          .then((answers) => {
            if (!answers) {
              this.canceled = true
              return finish([])
            }
            if (prompts.length === 1 && !prompts[0].echo && /password|密碼/i.test(prompts[0].prompt))
              this.pendingPassword = answers[0]
            finish(answers)
          })
          .catch(() => finish([]))
      }
    }
  }

  private handleClose(err?: Error): void {
    if (this.status === 'disconnected') return
    this.cleanup()
    this.setStatus('disconnected', err ? toYtError(err).message.replace(/^\[\w+\]\s*/, '') : undefined)
    this.emit('closed')
  }

  private cleanup(): void {
    this.sftpP = null
    const c = this.client
    this.client = null
    try {
      c?.end()
    } catch {
      /* ignore */
    }
    if (this.jumpConn) {
      const j = this.jumpConn
      this.jumpConn = undefined
      j.close()
    }
  }

  close(): void {
    if (this.status === 'disconnected') return
    this.cleanup()
    this.setStatus('disconnected')
    this.emit('closed')
  }

  requireClient(): Client {
    if (!this.client || this.status !== 'connected') {
      // connect() 中、ready 之後尚未設成 connected 時也允許
      if (this.client && this.status === 'connecting') return this.client
      throw new YtError('NOTCONNECTED', tt('尚未連線或連線已中斷'))
    }
    return this.client
  }

  // ---------- channels ----------

  async shell(cols: number, rows: number): Promise<ClientChannel> {
    return (await this.openShell(cols, rows)).ch
  }

  /** 開啟互動 shell；x11 表示這個 channel 是否成功要求了 X11 轉送 */
  async openShell(cols: number, rows: number): Promise<{ ch: ClientChannel; x11: boolean }> {
    const c = this.requireClient()
    const open = (x11: boolean): Promise<ClientChannel> =>
      new Promise((resolve, reject) => {
        c.shell(
          { term: 'xterm-256color', cols, rows, width: 0, height: 0 },
          { env: { COLORTERM: 'truecolor' }, ...(x11 ? { x11: this.x11.requestOptions() } : {}) } as never,
          (err, ch) => (err ? reject(err) : resolve(ch))
        )
      })
    if (this.params.x11 && !this.x11Refused) {
      try {
        return { ch: await open(true), x11: true }
      } catch (e) {
        if (!/X11/i.test((e as Error).message)) throw toYtError(e, tt('無法開啟終端機'))
        // 伺服器不允許 X11：照樣開終端機，並在介面提示原因
        this.markX11Refused()
      }
    }
    try {
      return { ch: await open(false), x11: false }
    } catch (e) {
      throw toYtError(e, tt('無法開啟終端機'))
    }
  }

  /** 已知的機密（登入密碼、sudo 密碼、金鑰密碼片語），送給 AI 前用來遮蔽 */
  knownSecrets(): string[] {
    return [this.loginPassword, this.params.password, this.sudoPassword, this.params.sudoPassword, this.params.passphrase].filter(
      (x): x is string => !!x
    )
  }

  private markX11Refused(): void {
    this.x11Refused = true
    this.x11.setError(tt(X11_REFUSED_MSG))
  }

  forwardOut(dstHost: string, dstPort: number, srcHost = '127.0.0.1', srcPort = 0): Promise<ClientChannel> {
    const c = this.requireClient()
    return new Promise((resolve, reject) => {
      c.forwardOut(srcHost, srcPort, dstHost, dstPort, (err, ch) =>
        err ? reject(toYtError(err, tt('無法轉送到 {dstHost}:{dstPort}', { dstHost, dstPort }))) : resolve(ch)
      )
    })
  }

  sftp(): Promise<SFTPWrapper> {
    if (!this.sftpP) {
      const c = this.requireClient()
      const p = new Promise<SFTPWrapper>((resolve, reject) => {
        c.sftp((err, s) => {
          if (err) {
            this.sftpP = null
            return reject(toYtError(err, tt('無法開啟 SFTP')))
          }
          s.on('close', () => {
            if (this.sftpP === p) this.sftpP = null
          })
          resolve(s)
        })
      })
      this.sftpP = p
    }
    return this.sftpP
  }

  async realpath(p: string): Promise<string> {
    const s = await this.sftp()
    return new Promise((resolve, reject) => s.realpath(p, (err, r) => (err ? reject(toYtError(err)) : resolve(r))))
  }

  async exec(command: string, opts: ExecOptions = {}): Promise<ExecOutput> {
    const client = this.requireClient()
    const release = opts.noSlot ? () => undefined : await this.execSlots.acquire()
    try {
      const ch = await new Promise<ClientChannel>((resolve, reject) => {
        const cb = (err: Error | undefined, s: ClientChannel): void => {
          if (!err) return resolve(s)
          if (opts.x11 && /X11/i.test(err.message)) {
            this.markX11Refused()
            return reject(new YtError('X11_REFUSED', tt(X11_REFUSED_MSG)))
          }
          reject(toYtError(err, tt('無法執行指令')))
        }
        if (opts.x11) client.exec(command, { x11: this.x11.requestOptions() } as never, cb)
        else client.exec(command, cb)
      })
      opts.onChannel?.(ch)
      const collect = opts.collect ?? !opts.onStdout
      return await new Promise<ExecOutput>((resolve, reject) => {
        const out: Buffer[] = []
        const errb: Buffer[] = []
        let outLen = 0
        let done = false
        let exitCode: number | null = null
        let exitSignal: string | undefined
        const timer = opts.timeoutMs
          ? setTimeout(() => {
              if (done) return
              done = true
              ch.close()
              reject(new YtError('TIMEOUT', tt('遠端指令執行逾時')))
            }, opts.timeoutMs)
          : null
        ch.on('exit', (code: number | null, signal?: string) => {
          exitCode = code
          exitSignal = signal
        })
        ch.on('data', (d: Buffer) => {
          opts.onStdout?.(d)
          if (collect) {
            out.push(d)
            outLen += d.length
            if (opts.maxBytes && outLen > opts.maxBytes && !done) {
              done = true
              ch.close()
              reject(new YtError('TOO_LARGE', tt('輸出超過大小上限')))
            }
          }
        })
        ch.stderr.on('data', (d: Buffer) => {
          opts.onStderr?.(d)
          errb.push(d)
        })
        ch.on('close', (code?: number) => {
          if (timer) clearTimeout(timer)
          if (done) return
          done = true
          resolve({
            code: exitCode ?? (typeof code === 'number' ? code : null),
            signal: exitSignal,
            stdout: Buffer.concat(out),
            stderr: Buffer.concat(errb)
          })
        })
      })
    } finally {
      release()
    }
  }

  async execText(command: string, timeoutMs = 20000): Promise<{ code: number | null; stdout: string; stderr: string }> {
    const r = await this.exec(command, { timeoutMs })
    return { code: r.code, stdout: r.stdout.toString('utf8'), stderr: r.stderr.toString('utf8') }
  }

  // ---------- sudo ----------

  /** 取得 sudo 密碼：快取 → 已儲存 → 登入密碼 → 詢問使用者。null 表示使用者取消。 */
  async getSudoPassword(): Promise<string | null> {
    const p = this.params
    if (this.sudoPassword) return this.sudoPassword
    if (p.sudoPassword && !this.sudoFailedSaved) return p.sudoPassword
    if (p.sudoUseLoginPassword && this.loginPassword && !this.sudoFailedLogin) return this.loginPassword
    const ans = await this.hooks.ui.askSecret({
      title: tt('sudo 密碼'),
      message: tt('請輸入 {username}@{host} 的 sudo 密碼', { username: p.username, host: p.host }),
      allowRemember: true,
      rememberLabel: tt('儲存 sudo 密碼（以作業系統金鑰加密）'),
      error: this.sudoLastFailed ? tt('先前的 sudo 密碼不正確，請重新輸入') : undefined
    })
    if (!ans) return null
    this.sudoRememberValue = ans.remember ? ans.value : undefined
    return ans.value
  }

  /** 回報某個 sudo 密碼是否成功，用於快取與失敗時改為詢問 */
  reportSudo(pw: string, ok: boolean): void {
    if (ok) {
      const changed = this.sudoPassword !== pw
      this.sudoPassword = pw
      this.sudoLastFailed = false
      if (this.sudoRememberValue === pw) {
        this.hooks.remember?.('sudo', pw)
        this.sudoRememberValue = undefined
      }
      if (changed) this.emit('sudo')
      return
    }
    if (this.sudoPassword === pw) this.sudoPassword = undefined
    if (pw === this.params.sudoPassword) this.sudoFailedSaved = true
    if (pw === this.loginPassword) this.sudoFailedLogin = true
    this.sudoLastFailed = true
    this.emit('sudo')
  }

  clearSudo(): void {
    this.sudoPassword = undefined
    this.emit('sudo')
  }

  /** 由使用者主動設定 sudo 密碼（未驗證，先當作快取） */
  setSudoPassword(pw: string): void {
    this.sudoPassword = pw
    this.sudoLastFailed = false
    this.emit('sudo')
  }

  /** 檢查 sudo：passwordless=免密碼；available=有 sudo 指令 */
  async sudoStatus(): Promise<{ available: boolean; passwordless: boolean }> {
    const r = await this.execText('command -v sudo >/dev/null 2>&1 || exit 127; sudo -n true 2>/dev/null', 10000)
    return { available: r.code !== 127, passwordless: r.code === 0 }
  }

  /**
   * 以 sudo 執行 shell 指令。透過 -S 與自訂提示字串偵測密碼提示，
   * 偵測到才送出密碼，避免密碼被當成指令的 stdin。
   */
  async sudoExec(
    command: string,
    opts: {
      timeoutMs?: number
      maxBytes?: number
      onStdout?(d: Buffer): void
      onStderr?(s: string): void
      onChannel?(ch: ClientChannel): void
    } = {}
  ): Promise<ExecOutput & { stderrText: string }> {
    const full = `sudo -S -p ${shq(SUDO_MARK)} -- sh -c ${shq(command)}`
    let prompts = 0
    let lastPw: string | undefined
    let canceled = false
    let pending = ''
    let ch: ClientChannel | undefined
    let errText = ''
    const handlePrompt = async (): Promise<void> => {
      prompts++
      if (prompts > 1 && lastPw !== undefined) this.reportSudo(lastPw, false)
      const pw = await this.getSudoPassword()
      if (pw === null) {
        canceled = true
        ch?.close()
        return
      }
      lastPw = pw
      ch?.write(pw + '\n')
    }
    const flushErr = (final: boolean): void => {
      let idx: number
      while ((idx = pending.indexOf(SUDO_MARK)) >= 0) {
        const before = pending.slice(0, idx)
        if (before) emitErr(before)
        pending = pending.slice(idx + SUDO_MARK.length)
        void handlePrompt()
      }
      // 保留可能是提示字串開頭的尾巴
      const keep = final ? 0 : SUDO_MARK.length - 1
      if (pending.length > keep) {
        emitErr(pending.slice(0, pending.length - keep))
        pending = pending.slice(pending.length - keep)
      }
    }
    const emitErr = (s: string): void => {
      const cleaned = s.replace(/^(Sorry, try again\.|對不起，請重試。?)\s*\n?/gm, '')
      if (!cleaned) return
      errText += cleaned
      opts.onStderr?.(cleaned)
    }
    const r = await this.exec(full, {
      timeoutMs: opts.timeoutMs,
      maxBytes: opts.maxBytes,
      onStdout: opts.onStdout,
      collect: !opts.onStdout,
      onChannel: (c) => {
        ch = c
        opts.onChannel?.(c)
      },
      onStderr: (d) => {
        pending += d.toString('utf8')
        flushErr(false)
      }
    })
    flushErr(true)
    if (canceled) throw new YtError('CANCELED', tt('已取消 sudo 操作'))
    if (/incorrect password attempt|密碼嘗試錯誤|次錯誤的密碼/i.test(errText)) {
      if (lastPw !== undefined) this.reportSudo(lastPw, false)
      throw new YtError('BADPASS', tt('sudo 密碼錯誤'))
    }
    if (/is not in the sudoers|not allowed to execute|may not run sudo|不在 sudoers/i.test(errText))
      throw new YtError('NOSUDO', tt('此帳號沒有 sudo 權限'))
    if (/a terminal is required|no tty present/i.test(errText))
      throw new YtError('NOTTY', tt('sudo 設定要求終端機（requiretty），請改用 root shell 分頁操作'))
    if (prompts > 0 && lastPw !== undefined) this.reportSudo(lastPw, true)
    return { ...r, stderrText: errText }
  }
}
