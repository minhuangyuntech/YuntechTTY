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
  TermNotice,
  TmuxSession,
  CommandDoc,
  TranscriptCursor,
  TranscriptRead,
  TransferInfo,
  X11App,
  X11Check,
  X11Settings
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
import { probeXServer } from './x11'
import { t as tt } from '@shared/i18n'

export interface CoreEvents {
  connStatus(info: ConnInfo): void
  termData(termId: string, data: Buffer): void
  termExit(termId: string, info: TermExitInfo): void
  termPrompt(termId: string, kind: PromptKind | null): void
  termNotice?(termId: string, kind: TermNotice): void
  transfer(info: TransferInfo): void
  forwards(list: ActiveForward[]): void
  sudoRun(ev: SudoRunEvent): void
  x11Apps?(list: X11App[]): void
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
  x11Config?(): Partial<X11Settings>
}

interface X11AppEntry {
  info: X11App
  conn: SshConnection
  ch?: ClientChannel
}

/** 啟動的圖形程式輸出只保留最後這麼多字元 */
const X11_OUTPUT_TAIL = 4000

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
  private x11Apps = new Map<string, X11AppEntry>()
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
    if (!e) throw new YtError('NOTFOUND', tt('找不到此連線'))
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
      color: e.color,
      x11: {
        enabled: !!p.x11,
        display: e.conn.x11.display(),
        refused: e.conn.x11Refused,
        ...e.conn.x11.status()
      }
    }
  }

  listConnections(): ConnInfo[] {
    return [...this.conns.keys()].map((id) => this.connInfo(id))
  }

  conn(connId: string): SshConnection {
    const e = this.conns.get(connId)
    if (!e) throw new YtError('NOTFOUND', tt('找不到此連線，請重新連線'))
    return e.conn
  }

  async openConnection(profileId: string, connId: string): Promise<ConnInfo> {
    const params = this.deps.profiles.resolve(profileId)
    if (!params) throw new YtError('NOTFOUND', tt('找不到連線設定'))
    let entry = this.conns.get(connId)
    if (!entry) {
      const conn = new SshConnection(connId, params, {
        ui: this.deps.ui,
        knownHosts: this.deps.knownHosts,
        remember: (k, v) => this.deps.profiles.remember(profileId, k, v),
        readOpenSshKnownHosts: this.deps.readOpenSshKnownHosts,
        sshDir: this.deps.sshDir,
        disableAgent: this.deps.disableAgent,
        x11Config: () => this.deps.x11Config?.() ?? {}
      })
      const e: ConnEntry = { conn, profileId, color: params.color, forwards: new Map(), resume: new Set() }
      entry = e
      this.conns.set(connId, e)
      conn.on('status', () => this.emitConn(connId))
      conn.on('sudo', () => this.emitConn(connId))
      conn.on('x11', () => this.emitConn(connId))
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
    const { ch, x11 } = await conn.openShell(opts.cols || 80, opts.rows || 24)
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
        prompt: (id, kind) => this.ev.termPrompt(id, kind),
        notice: (id, kind) => this.ev.termNotice?.(id, kind)
      },
      { initialCommand: opts.initialCommand, autoSudo: opts.autoSudo, x11 }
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
  // ---------- X11 圖形程式 ----------

  /** 此連線已知的密碼（送給 AI 前遮蔽用）；連線不存在時回傳空陣列 */
  knownSecrets(connId: string): string[] {
    return this.conns.get(connId)?.conn.knownSecrets() ?? []
  }

  /** 切換此連線之後開啟的終端機是否要求 X11（同時清除先前「伺服器拒絕」的狀態，讓使用者修好設定後可重試） */
  setX11Enabled(connId: string, on: boolean): void {
    const c = this.conn(connId)
    c.params = { ...c.params, x11: on }
    c.x11Refused = false
    c.x11.setError(undefined)
  }

  listX11Apps(): X11App[] {
    return [...this.x11Apps.values()].map((e) => e.info)
  }

  private emitX11Apps(): void {
    this.ev.x11Apps?.(this.listX11Apps())
  }

  /**
   * 以 X11 轉送在遠端啟動圖形程式（不需開終端機）。程式在自己的 exec channel 中執行，
   * 第一行輸出 PID（sshd 會讓它成為行程群組領頭），停止時對整個群組送 TERM。
   * 等到程式真的開始（或立即失敗）才回傳。
   */
  async launchX11App(connId: string, appId: string, command: string): Promise<X11App> {
    const c = this.conn(connId)
    const cmd = command.trim()
    if (!cmd) throw new YtError('EMPTY', tt('請輸入要執行的程式'))
    const ipath = await interactivePath(c)
    const script =
      `echo "__YTPID__$$"; cd "$HOME" 2>/dev/null; ` +
      `${ipath ? `PATH=${shq(ipath)}:"$PATH"; ` : ''}PATH="$PATH:$HOME/.local/bin"; export PATH; ${cmd}`
    const entry: X11AppEntry = {
      conn: c,
      info: { id: appId, connId, command: cmd, status: 'starting', output: '', startedAt: Date.now() }
    }
    this.x11Apps.set(appId, entry)
    this.emitX11Apps()
    const update = (patch: Partial<X11App>): void => {
      entry.info = { ...entry.info, ...patch }
      this.emitX11Apps()
    }
    const append = (text: string): void => {
      if (!text) return
      const out = (entry.info.output + text).slice(-X11_OUTPUT_TAIL)
      update({ output: out })
    }
    let settle: (() => void) | null = null
    const started = new Promise<void>((resolve) => (settle = resolve))
    const done = (): void => {
      settle?.()
      settle = null
    }
    const dec = new StringDecoder('utf8')
    let head = ''
    c.exec(`exec sh -c ${shq(script)}`, {
      x11: true,
      noSlot: true,
      collect: false,
      onChannel: (ch) => {
        entry.ch = ch
        ch.end()
      },
      onStdout: (d) => {
        const s = dec.write(d)
        if (entry.info.pid === undefined) {
          head += s
          const m = /__YTPID__(\d+)\r?\n/.exec(head)
          if (!m) return
          update({ pid: Number(m[1]), status: 'running' })
          append(head.slice(m.index + m[0].length))
          // 等一下再回報「已啟動」，指令不存在等立即失敗的情況才來得及反映
          setTimeout(done, 600)
          return
        }
        append(s)
      },
      onStderr: (d) => append(d.toString('utf8'))
    })
      .then((r) => {
        let out = entry.info.output
        if (r.code === 127) out += tt('\n（找不到指令。Ubuntu／Debian 可用 sudo apt install x11-apps 安裝 xeyes、xclock 等測試程式）')
        if (/cannot open display|can't open display|unable to open display/i.test(out))
          out += tt('\n（無法開啟畫面：請在「診斷」確認本機 X 伺服器與遠端 X11 設定）')
        update({ status: 'exited', code: r.code, signal: r.signal, endedAt: Date.now(), output: out.slice(-X11_OUTPUT_TAIL) })
      })
      .catch((e) => update({ status: 'error', endedAt: Date.now(), output: (entry.info.output + '\n' + (e as Error).message.replace(/^\[\w+\]\s*/, '')).trim() }))
      .finally(() => {
        entry.ch = undefined
        done()
      })
    await Promise.race([started, new Promise((r) => setTimeout(r, 8000))])
    return entry.info
  }

  async stopX11App(appId: string): Promise<void> {
    const e = this.x11Apps.get(appId)
    if (!e || (e.info.status !== 'running' && e.info.status !== 'starting')) return
    const pid = e.info.pid
    if (pid && e.conn.status === 'connected') {
      await e.conn.execText(`kill -TERM -- -${pid} 2>/dev/null || kill -TERM ${pid} 2>/dev/null`, 10000).catch(() => undefined)
      setTimeout(() => e.ch?.close(), 3000)
    } else e.ch?.close()
  }

  dismissX11App(appId: string): void {
    const e = this.x11Apps.get(appId)
    if (!e || e.info.status === 'running' || e.info.status === 'starting') return
    this.x11Apps.delete(appId)
    this.emitX11Apps()
  }

  /** 逐項檢查 X11 轉送：本機 X 伺服器 → 遠端 sshd 是否允許 → xauth → 端對端 */
  async diagnoseX11(connId: string): Promise<X11Check[]> {
    const c = this.conn(connId)
    const checks: X11Check[] = []
    const probe = await probeXServer(this.deps.x11Config?.() ?? {})
    checks.push({ ok: probe.ok, label: tt('本機 X 伺服器'), detail: probe.message })
    let display = ''
    try {
      const r = await c.exec(`printf '__D__%s\\n' "$DISPLAY"`, { x11: true, timeoutMs: 15000 })
      display = /__D__(.*)/.exec(r.stdout.toString('utf8'))?.[1].trim() ?? ''
      checks.push({
        ok: !!display,
        label: tt('遠端允許 X11 轉送'),
        detail: display ? tt('sshd 已設定 DISPLAY={display}', { display }) : tt('sshd 接受了要求，但沒有設定 DISPLAY')
      })
    } catch (e) {
      const info = await c
        .execText(
          `command -v xauth 2>/dev/null || ls /usr/bin/xauth /usr/X11R6/bin/xauth /opt/X11/bin/xauth 2>/dev/null | head -n 1; echo __CFG__; ` +
            `grep -hiE '^[[:space:]]*X11(Forwarding|UseLocalhost)' /etc/ssh/sshd_config /etc/ssh/sshd_config.d/*.conf 2>/dev/null`,
          15000
        )
        .catch(() => null)
      const [xauth = '', cfg = ''] = (info?.stdout ?? '').split('__CFG__').map((x) => x.trim())
      const cfgLine = cfg.split('\n').map((l) => l.trim()).filter(Boolean).join('；')
      const looksOn = /x11forwarding\s+yes/i.test(cfg) && !/x11forwarding\s+no/i.test(cfg)
      checks.push({
        ok: false,
        label: tt('遠端允許 X11 轉送'),
        detail:
          `${(e as Error).message.replace(/^\[\w+\]\s*/, '').replace(/（可在.*）$/, '')}。` +
          (cfgLine ? tt('/etc/ssh/sshd_config 中的設定：{cfgLine}。', { cfgLine }) : '') +
          (looksOn
            ? tt('設定檔看起來已允許，可能是 sshd 尚未重新載入設定、Match 區塊另有限制、使用了其他設定檔，或缺少 xauth。')
            : tt('需由管理員在 /etc/ssh/sshd_config 設定「X11Forwarding yes」，再執行 sudo systemctl reload ssh（或 sshd）。'))
      })
      checks.push({
        ok: info ? !!xauth : null,
        label: tt('遠端 xauth'),
        detail: xauth ? tt('已安裝：{xauth}', { xauth }) : info ? tt('未安裝。Ubuntu／Debian：sudo apt install xauth；RHEL／Rocky：sudo dnf install xorg-x11-xauth') : tt('無法檢查')
      })
    }
    if (display) {
      const test =
        `if command -v xdpyinfo >/dev/null 2>&1; then xdpyinfo 2>&1 | grep -E 'name of display|vendor string|dimensions' ; ` +
        `elif command -v xset >/dev/null 2>&1; then xset q >/dev/null 2>&1 && echo 'xset q OK' || xset q 2>&1 | head -n 3; ` +
        `elif command -v python3 >/dev/null 2>&1 && python3 -c 'import tkinter' 2>/dev/null; then ` +
        `python3 -c 'import tkinter; r=tkinter.Tk(); print("tkinter OK", r.winfo_screenwidth(), "x", r.winfo_screenheight()); r.destroy()' 2>&1 | tail -n 3; ` +
        `else echo __NOTOOL__; fi`
      try {
        const r = await c.exec(test, { x11: true, timeoutMs: 20000 })
        const out = (r.stdout.toString('utf8') + r.stderr.toString('utf8')).trim()
        if (out.includes('__NOTOOL__'))
          checks.push({ ok: null, label: tt('端對端測試'), detail: tt('略過：遠端沒有 xdpyinfo、xset 或 tkinter。可安裝 x11-utils 後再試，或直接啟動要用的程式') })
        else
          checks.push({
            ok: r.code === 0 && !/unable|cannot|can't|refused|error/i.test(out),
            label: tt('端對端測試（遠端程式 → 本機畫面）'),
            detail: out.split('\n').map((l) => l.trim()).join('\n') || tt('結束碼 {code}', { code: r.code })
          })
      } catch (e) {
        checks.push({ ok: false, label: tt('端對端測試'), detail: (e as Error).message.replace(/^\[\w+\]\s*/, '') })
      }
    }
    return checks
  }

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
    if (signal?.aborted) throw new YtError('CANCELED', tt('已取消'))
    if (r.code !== 0) {
      const err = r.stderr.toString('utf8').trim()
      if (r.code === 127 || /command not found|not found/i.test(err))
        throw new YtError('AI_REMOTE', tt('遠端找不到「{v}」，請先安裝並登入，或改用 API Key 模式', { v: command.split(/\s+/)[0] }))
      throw new YtError('AI_REMOTE', err.slice(0, 600) || tt('遠端指令結束代碼 {code}', { code: r.code }))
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
    if (!e) throw new YtError('NOTFOUND', tt('找不到此連線'))
    for (const [cid, other] of this.conns)
      for (const f of other.forwards.values())
        if (f.spec.localPort === spec.localPort && f.status === 'listening' && !(cid === connId && f.spec.id === spec.id))
          throw new YtError('EADDRINUSE', tt('本機連接埠 {localPort} 已被其他轉送使用', { localPort: spec.localPort }))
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
