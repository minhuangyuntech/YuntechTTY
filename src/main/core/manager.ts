import { StringDecoder } from 'node:string_decoder'
import type { ClientChannel } from 'ssh2'
import { shq } from '@shared/shell'
import type {
  ActiveForward,
  ConnInfo,
  FileEntry,
  FileReadResult,
  PortForwardSpec,
  PromptKind,
  RemoteEnvInfo,
  SudoRunEvent,
  TermExitInfo,
  TermOpenOptions,
  TmuxSession,
  CommandDoc,
  TranscriptCursor,
  TranscriptRead,
  TransferInfo
} from '@shared/types'
import { SshConnection, type ConnectParams, type KnownHostsStore, type UiBridge } from './connection'
import { YtError } from './errors'
import * as files from './files'
import { LocalForward } from './forward'
import { detectRemoteEnv, interactivePath, killTmux, listTmux } from './remote-env'
import { readTranscript, tmuxCapture, tmuxCwd } from './transcripts'
import { commandContext, commandHelp } from './cmdhelp'
import type { CmdLang } from '@shared/cmd'
import { TerminalSession } from './terminal'
import { Transfers } from './transfer'

export interface CoreEvents {
  connStatus(info: ConnInfo): void
  termData(termId: string, data: Buffer): void
  termExit(termId: string, info: TermExitInfo): void
  termPrompt(termId: string, kind: PromptKind | null): void
  transfer(info: TransferInfo): void
  forwards(list: ActiveForward[]): void
  sudoRun(ev: SudoRunEvent): void
}

export interface ResolvedProfile extends ConnectParams {
  profileId: string
  color?: string
  forwards?: PortForwardSpec[]
}

export interface ProfileResolver {
  resolve(profileId: string): ResolvedProfile | null
  remember(profileId: string, kind: 'password' | 'passphrase' | 'sudo', value: string): void
  touch(profileId: string): void
}

export interface CoreDeps {
  ui: UiBridge
  knownHosts: KnownHostsStore
  profiles: ProfileResolver
  readOpenSshKnownHosts?(): string | null
  sshDir?: string
  disableAgent?: boolean
  fallbackEncoding?(): string
}

interface ConnEntry {
  conn: SshConnection
  profileId: string
  color?: string
  forwards: Map<string, LocalForward>
  /** 斷線前在執行中的轉送，重新連線後自動恢復 */
  resume: Set<string>
}

/** 應用程式核心：管理所有連線、終端機、檔案、轉送。不依賴 Electron。 */
export class Core {
  private conns = new Map<string, ConnEntry>()
  private terms = new Map<string, TerminalSession>()
  private sudoRuns = new Map<string, ClientChannel>()
  readonly transfers: Transfers

  constructor(
    private ev: CoreEvents,
    private deps: CoreDeps
  ) {
    this.transfers = new Transfers((t) => ev.transfer(t))
  }

  // ---------- connections ----------

  connInfo(id: string): ConnInfo {
    const e = this.conns.get(id)
    if (!e) throw new YtError('NOTFOUND', '找不到此連線')
    const p = e.conn.params
    return {
      id,
      profileId: e.profileId,
      title: p.title,
      host: p.host,
      port: p.port,
      username: p.username,
      status: e.conn.status,
      error: e.conn.error,
      homeDir: e.conn.homeDir,
      sudoCached: e.conn.sudoCached,
      color: e.color
    }
  }

  listConnections(): ConnInfo[] {
    return [...this.conns.keys()].map((id) => this.connInfo(id))
  }

  conn(connId: string): SshConnection {
    const e = this.conns.get(connId)
    if (!e) throw new YtError('NOTFOUND', '找不到此連線，請重新連線')
    return e.conn
  }

  async openConnection(profileId: string, connId: string): Promise<ConnInfo> {
    const params = this.deps.profiles.resolve(profileId)
    if (!params) throw new YtError('NOTFOUND', '找不到連線設定')
    let entry = this.conns.get(connId)
    if (!entry) {
      const conn = new SshConnection(connId, params, {
        ui: this.deps.ui,
        knownHosts: this.deps.knownHosts,
        remember: (k, v) => this.deps.profiles.remember(profileId, k, v),
        readOpenSshKnownHosts: this.deps.readOpenSshKnownHosts,
        sshDir: this.deps.sshDir,
        disableAgent: this.deps.disableAgent
      })
      const e: ConnEntry = { conn, profileId, color: params.color, forwards: new Map(), resume: new Set() }
      entry = e
      this.conns.set(connId, e)
      conn.on('status', () => this.emitConn(connId))
      conn.on('sudo', () => this.emitConn(connId))
      conn.on('closed', () => {
        for (const t of this.terms.values()) if (t.conn === conn) t.markDisconnected()
        for (const [id, f] of e.forwards) {
          if (f.status === 'listening') e.resume.add(id)
          f.stop()
        }
        this.emitForwards()
      })
    } else {
      entry.conn.params = params
      entry.color = params.color
    }
    await entry.conn.connect()
    this.deps.profiles.touch(profileId)
    // 自動啟動與恢復連接埠轉送
    for (const spec of params.forwards ?? []) {
      if (spec.autoStart && !entry.forwards.has(spec.id)) await this.addForward(connId, spec).catch(() => undefined)
    }
    for (const id of entry.resume) {
      const f = entry.forwards.get(id)
      if (f) await f.start().catch(() => undefined)
    }
    entry.resume.clear()
    return this.connInfo(connId)
  }

  private emitConn(connId: string): void {
    if (this.conns.has(connId)) this.ev.connStatus(this.connInfo(connId))
  }

  closeConnection(connId: string): void {
    const e = this.conns.get(connId)
    if (!e) return
    for (const f of e.forwards.values()) f.stop()
    e.forwards.clear()
    e.conn.close()
    this.ev.connStatus({ ...this.connInfo(connId), status: 'disconnected' })
    this.conns.delete(connId)
    this.emitForwards()
  }

  closeAll(): void {
    for (const id of [...this.conns.keys()]) this.closeConnection(id)
  }

  // ---------- terminals ----------

  async openTerminal(connId: string, termId: string, opts: TermOpenOptions): Promise<void> {
    const conn = this.conn(connId)
    if (this.terms.has(termId)) this.terms.get(termId)!.close()
    const ch = await conn.shell(opts.cols || 80, opts.rows || 24)
    const t = new TerminalSession(
      termId,
      conn,
      ch,
      {
        data: (id, d) => this.ev.termData(id, d),
        exit: (id, info) => {
          if (this.terms.get(id) === t) this.terms.delete(id)
          this.ev.termExit(id, info)
        },
        prompt: (id, kind) => this.ev.termPrompt(id, kind)
      },
      { initialCommand: opts.initialCommand, autoSudo: opts.autoSudo }
    )
    this.terms.set(termId, t)
  }

  private term(termId: string): TerminalSession | undefined {
    return this.terms.get(termId)
  }

  termWrite(termId: string, data: string): void {
    this.term(termId)?.write(data)
  }

  termResize(termId: string, cols: number, rows: number): void {
    this.term(termId)?.resize(cols, rows)
  }

  termAck(termId: string, bytes: number): void {
    this.term(termId)?.ack(bytes)
  }

  termClose(termId: string): void {
    this.term(termId)?.close()
    this.terms.delete(termId)
  }

  async termFill(termId: string, kind: PromptKind): Promise<boolean> {
    const t = this.term(termId)
    if (!t) return false
    return t.fill(kind)
  }

  // ---------- files ----------

  listDir(connId: string, dir: string, sudo = false): Promise<FileEntry[]> {
    const c = this.conn(connId)
    return sudo ? files.listDirSudo(c, dir) : files.listDir(c, dir)
  }

  readFile(connId: string, p: string, opts: { sudo?: boolean; force?: boolean } = {}): Promise<FileReadResult> {
    return files.readTextFile(this.conn(connId), p, { ...opts, fallbackEncoding: this.deps.fallbackEncoding?.() })
  }

  writeFile(connId: string, p: string, content: string, encoding: string, sudo = false): Promise<{ mtime: number; size: number }> {
    return files.writeTextFile(this.conn(connId), p, content, encoding, sudo)
  }

  stat(connId: string, p: string): Promise<FileEntry> {
    return files.statEntry(this.conn(connId), p)
  }

  realpath(connId: string, p: string): Promise<string> {
    return this.conn(connId).realpath(p)
  }

  mkdir(connId: string, p: string, sudo = false): Promise<void> {
    return files.makeDir(this.conn(connId), p, sudo)
  }

  createFile(connId: string, p: string, sudo = false): Promise<void> {
    return files.createFile(this.conn(connId), p, sudo)
  }

  rename(connId: string, from: string, to: string, sudo = false): Promise<void> {
    return files.renamePath(this.conn(connId), from, to, sudo)
  }

  remove(connId: string, paths: string[], sudo = false): Promise<void> {
    return files.removePaths(this.conn(connId), paths, sudo)
  }

  chmod(connId: string, p: string, mode: number, opts: { sudo?: boolean; recursive?: boolean }): Promise<void> {
    return files.chmodPath(this.conn(connId), p, mode, opts)
  }

  chown(connId: string, p: string, owner: string, recursive = false): Promise<void> {
    return files.chownPath(this.conn(connId), p, owner, { recursive })
  }

  upload(connId: string, localPaths: string[], remoteDir: string, sudo = false): Promise<TransferInfo> {
    return this.transfers.upload(this.conn(connId), connId, localPaths, remoteDir, this.deps.ui, { sudo })
  }

  download(connId: string, remotePaths: string[], localDir: string, sudo = false): Promise<TransferInfo> {
    return this.transfers.download(this.conn(connId), connId, remotePaths, localDir, this.deps.ui, { sudo })
  }

  uploadPaste(connId: string, data: Buffer, ext: string): Promise<string> {
    return files.uploadPaste(this.conn(connId), data, ext)
  }

  // ---------- exec / sudo ----------

  async exec(connId: string, command: string, timeoutMs = 30000): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return this.conn(connId).execText(command, timeoutMs)
  }

  sudoStatus(connId: string): Promise<{ available: boolean; passwordless: boolean }> {
    return this.conn(connId).sudoStatus()
  }

  setSudoPassword(connId: string, pw: string | null): void {
    const c = this.conn(connId)
    if (pw === null) c.clearSudo()
    else c.setSudoPassword(pw)
  }

  /** 以 sudo 執行指令並串流輸出（「以 sudo 執行指令」視窗） */
  async sudoRun(connId: string, runId: string, command: string): Promise<number | null> {
    const c = this.conn(connId)
    try {
      const r = await c.sudoExec(command, {
        onStdout: (d) => this.ev.sudoRun({ runId, type: 'stdout', data: d.toString('utf8') }),
        onStderr: (s) => this.ev.sudoRun({ runId, type: 'stderr', data: s }),
        onChannel: (ch) => this.sudoRuns.set(runId, ch)
      })
      this.ev.sudoRun({ runId, type: 'exit', code: r.code })
      return r.code
    } catch (e) {
      this.ev.sudoRun({ runId, type: 'error', data: String((e as Error).message).replace(/^\[\w+\]\s*/, '') })
      throw e
    } finally {
      this.sudoRuns.delete(runId)
    }
  }

  sudoCancel(runId: string): void {
    const ch = this.sudoRuns.get(runId)
    if (!ch) return
    try {
      ch.signal('INT')
    } catch {
      /* ignore */
    }
    setTimeout(() => ch.close(), 300)
  }

  // ---------- agents ----------

  detectEnv(connId: string, agents: { id: string; command: string }[]): Promise<RemoteEnvInfo> {
    return detectRemoteEnv(this.conn(connId), agents)
  }

  tmuxList(connId: string): Promise<TmuxSession[]> {
    return listTmux(this.conn(connId))
  }

  tmuxKill(connId: string, name: string): Promise<void> {
    return killTmux(this.conn(connId), name)
  }

  // ---------- AI：工作階段紀錄、畫面擷取、遠端 CLI ----------

  async readTranscript(
    connId: string,
    q: { agentId: string; cwd?: string; tmuxSession?: string; cursor?: TranscriptCursor | null }
  ): Promise<TranscriptRead & { cwd: string }> {
    const c = this.conn(connId)
    let cwd = q.cwd ?? ''
    if (!cwd && q.tmuxSession) cwd = await tmuxCwd(c, q.tmuxSession).catch(() => '')
    const r = await readTranscript(c, q.agentId, cwd, q.cursor)
    return { ...r, cwd }
  }

  tmuxCapture(connId: string, session: string, lines?: number): Promise<string> {
    return tmuxCapture(this.conn(connId), session, lines)
  }

  /** 在遠端以使用者的互動式 PATH 執行 AI CLI（例如 claude -p），內容由 stdin 提供 */
  async runRemoteAi(
    connId: string,
    command: string,
    instruction: string,
    stdin: string,
    onOut: (s: string) => void,
    signal?: AbortSignal
  ): Promise<string> {
    const c = this.conn(connId)
    const ipath = await interactivePath(c)
    const cmd =
      `cd "$HOME" 2>/dev/null; ${ipath ? `PATH=${shq(ipath)}:"$PATH"; ` : ''}PATH="$PATH:$HOME/.local/bin:$HOME/.npm-global/bin"; export PATH; ` +
      `${command} ${shq(instruction)}`
    const dec = new StringDecoder('utf8')
    let out = ''
    const r = await c.exec(cmd, {
      timeoutMs: 300_000,
      collect: false,
      onChannel: (ch) => {
        ch.end(stdin)
        signal?.addEventListener('abort', () => ch.close())
      },
      onStdout: (d) => {
        const s = dec.write(d)
        out += s
        if (s) onOut(s)
      }
    })
    out += dec.end()
    if (signal?.aborted) throw new YtError('CANCELED', '已取消')
    if (r.code !== 0) {
      const err = r.stderr.toString('utf8').trim()
      if (r.code === 127 || /command not found|not found/i.test(err))
        throw new YtError('AI_REMOTE', `遠端找不到「${command.split(/\s+/)[0]}」，請先安裝並登入，或改用 API Key 模式`)
      throw new YtError('AI_REMOTE', err.slice(0, 600) || `遠端指令結束代碼 ${r.code}`)
    }
    return out.trim()
  }

  // ---------- 指令助手 ----------

  commandHelp(connId: string, query: string, lang: CmdLang): Promise<CommandDoc> {
    return commandHelp(this.conn(connId), query, lang)
  }

  private contextCache = new Map<string, { at: number; text: string }>()

  async commandContext(connId: string): Promise<string> {
    const c = this.contextCache.get(connId)
    if (c && Date.now() - c.at < 10 * 60_000) return c.text
    const text = await commandContext(this.conn(connId))
    this.contextCache.set(connId, { at: Date.now(), text })
    return text
  }

  // ---------- forwards ----------

  listForwards(): ActiveForward[] {
    const out: ActiveForward[] = []
    for (const [connId, e] of this.conns)
      for (const f of e.forwards.values())
        out.push({ ...f.spec, connId, status: f.status, error: f.error, connections: f.connections })
    return out
  }

  private emitForwards(): void {
    this.ev.forwards(this.listForwards())
  }

  async addForward(connId: string, spec: PortForwardSpec): Promise<void> {
    const e = this.conns.get(connId)
    if (!e) throw new YtError('NOTFOUND', '找不到此連線')
    for (const [cid, other] of this.conns)
      for (const f of other.forwards.values())
        if (f.spec.localPort === spec.localPort && f.status === 'listening' && !(cid === connId && f.spec.id === spec.id))
          throw new YtError('EADDRINUSE', `本機連接埠 ${spec.localPort} 已被其他轉送使用`)
    e.forwards.get(spec.id)?.stop()
    const f = new LocalForward(spec, e.conn, () => this.emitForwards())
    e.forwards.set(spec.id, f)
    try {
      await f.start()
    } finally {
      this.emitForwards()
    }
  }

  removeForward(connId: string, id: string): void {
    const e = this.conns.get(connId)
    const f = e?.forwards.get(id)
    if (!f) return
    f.stop()
    e!.forwards.delete(id)
    this.emitForwards()
  }
}
