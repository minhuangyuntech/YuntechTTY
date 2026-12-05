import { StringDecoder } from 'node:string_decoder'
import type { ClientChannel } from 'ssh2'
import type { PromptKind, TermExitInfo, TermNotice } from '@shared/types'
import type { SshConnection } from './connection'
import { t } from '@shared/i18n'

export interface TerminalSink {
  data(termId: string, chunk: Buffer): void
  exit(termId: string, info: TermExitInfo): void
  prompt(termId: string, kind: PromptKind | null): void
  notice?(termId: string, kind: TermNotice): void
}

// 流量控制：介面尚未處理的資料超過 HIGH 就暫停讀取遠端，降到 LOW 再恢復
const HIGH = 4 * 1024 * 1024
const LOW = 512 * 1024

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-9A-Za-z]|\x1b[=>78]/g
export const SUDO_PROMPT_RE = /\[sudo\][^\n]*[:：]\s*$/
export const PASSWORD_PROMPT_RE = /(?:password|passphrase|密碼|口令)[^\n]{0,60}[:：]\s*$/i
const SUDO_FAIL_RE = /Sorry, try again|對不起，請重試|incorrect password attempt/i
/** 圖形程式無法開啟畫面的常見訊息（Xlib、GTK、Qt、Firefox、tkinter） */
export const NO_DISPLAY_RE =
  /can'?t open display|cannot open display|unable to open (?:x )?display|could not connect to display|no \$?DISPLAY environment variable|no display name and no \$DISPLAY/i

export function detectPrompt(tail: string): PromptKind | null {
  let last = tail.slice(tail.lastIndexOf('\n') + 1)
  const cr = last.lastIndexOf('\r')
  if (cr >= 0 && cr < last.length - 1) last = last.slice(cr + 1)
  if (SUDO_PROMPT_RE.test(last)) return 'sudo'
  if (PASSWORD_PROMPT_RE.test(last)) return 'password'
  return null
}

export class TerminalSession {
  private buf: Buffer[] = []
  private bufLen = 0
  private flushTimer: NodeJS.Timeout | null = null
  private unacked = 0
  private paused = false
  private decoder = new StringDecoder('utf8')
  private tail = ''
  private promptKind: PromptKind | null = null
  private autoSudoDone = false
  private pendingInitial?: string
  private initialTimer: NodeJS.Timeout | null = null
  private initialDeadline = 0
  private sudoCheck?: { pw: string; timer: NodeJS.Timeout }
  private exitCode: number | null = null
  private displayScan = ''
  private lastNotice = 0
  /** 這個分頁開啟時是否有 X11 轉送 */
  readonly x11: boolean
  closed = false

  constructor(
    public readonly id: string,
    public readonly conn: SshConnection,
    private ch: ClientChannel,
    private sink: TerminalSink,
    opts: { initialCommand?: string; autoSudo?: boolean; x11?: boolean } = {}
  ) {
    this.x11 = !!opts.x11
    this.autoSudoDone = !opts.autoSudo
    ch.on('data', (d: Buffer) => this.onData(d))
    ch.stderr?.on('data', (d: Buffer) => this.onData(d))
    ch.on('exit', (code: number | null) => (this.exitCode = code))
    ch.on('close', () => this.onClose())
    if (opts.initialCommand) {
      this.pendingInitial = opts.initialCommand
      this.initialDeadline = Date.now() + 2500
      this.initialTimer = setTimeout(() => this.sendInitial(), 2500)
    }
  }

  private sendInitial(): void {
    if (this.initialTimer) clearTimeout(this.initialTimer)
    this.initialTimer = null
    const cmd = this.pendingInitial
    this.pendingInitial = undefined
    if (cmd && !this.closed) this.ch.write(cmd + '\r')
  }

  private onData(d: Buffer): void {
    this.enqueue(d)
    this.scan(d)
    if (this.pendingInitial) {
      // 等 shell 提示字元出現、輸出停頓 150ms 後再送出初始指令
      if (this.initialTimer) clearTimeout(this.initialTimer)
      const wait = Math.max(0, Math.min(150, this.initialDeadline - Date.now()))
      this.initialTimer = setTimeout(() => this.sendInitial(), wait)
    }
  }

  private enqueue(d: Buffer): void {
    this.buf.push(d)
    this.bufLen += d.length
    this.unacked += d.length
    if (this.unacked > HIGH && !this.paused) {
      this.paused = true
      this.ch.pause()
    }
    if (this.bufLen >= 64 * 1024) this.flush()
    else if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), 4)
  }

  private flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = null
    if (!this.bufLen) return
    const chunk = this.buf.length === 1 ? this.buf[0] : Buffer.concat(this.buf)
    this.buf = []
    this.bufLen = 0
    this.sink.data(this.id, chunk)
  }

  ack(n: number): void {
    this.unacked = Math.max(0, this.unacked - n)
    if (this.paused && this.unacked < LOW) {
      this.paused = false
      this.ch.resume()
    }
  }

  private scan(d: Buffer): void {
    const text = this.decoder.write(d).replace(ANSI_RE, '')
    if (!text) return
    this.tail = (this.tail + text).slice(-400)
    this.displayScan = (this.displayScan + text).slice(-300)
    if (NO_DISPLAY_RE.test(this.displayScan)) {
      this.displayScan = ''
      if (Date.now() - this.lastNotice > 5000) {
        this.lastNotice = Date.now()
        this.sink.notice?.(this.id, this.x11 ? 'x11-fail' : 'x11-off')
      }
    }
    if (this.sudoCheck && SUDO_FAIL_RE.test(text)) {
      this.finishSudoCheck(false)
    }
    const kind = detectPrompt(this.tail)
    if (kind === 'sudo' && this.sudoCheck) this.finishSudoCheck(false)
    if (kind === this.promptKind) return
    this.promptKind = kind
    if (kind === 'sudo' && !this.autoSudoDone) {
      this.autoSudoDone = true
      void this.fill('sudo')
      return
    }
    this.sink.prompt(this.id, kind)
  }

  private finishSudoCheck(ok: boolean): void {
    const c = this.sudoCheck
    if (!c) return
    clearTimeout(c.timer)
    this.sudoCheck = undefined
    this.conn.reportSudo(c.pw, ok)
  }

  /** 把密碼送進終端機。sudo 會使用快取／已存／登入密碼，必要時詢問使用者。 */
  async fill(kind: PromptKind): Promise<boolean> {
    if (this.closed) return false
    if (kind === 'sudo') {
      const pw = await this.conn.getSudoPassword()
      if (pw === null || this.closed) return false
      this.ch.write(pw + '\r')
      if (this.sudoCheck) clearTimeout(this.sudoCheck.timer)
      this.sudoCheck = { pw, timer: setTimeout(() => this.finishSudoCheck(true), 3000) }
    } else {
      const ans = await this.conn.hooks.ui.askSecret({
        title: t('輸入密碼'),
        message: t('輸入的密碼會直接送到終端機，不會顯示也不會儲存。'),
        allowRemember: false
      })
      if (!ans || this.closed) return false
      this.ch.write(ans.value + '\r')
    }
    this.promptKind = null
    this.tail = ''
    this.sink.prompt(this.id, null)
    return true
  }

  write(data: string | Buffer): void {
    if (!this.closed) this.ch.write(data)
  }

  resize(cols: number, rows: number): void {
    if (!this.closed && cols > 0 && rows > 0) this.ch.setWindow(rows, cols, 0, 0)
  }

  private onClose(): void {
    if (this.closed) return
    this.flush()
    this.closed = true
    if (this.initialTimer) clearTimeout(this.initialTimer)
    if (this.sudoCheck) clearTimeout(this.sudoCheck.timer)
    const disconnected = this.conn.status !== 'connected'
    this.sink.exit(this.id, {
      reason: disconnected ? 'disconnected' : 'exit',
      code: this.exitCode
    })
  }

  close(): void {
    if (this.closed) return
    try {
      this.ch.close()
    } catch {
      /* ignore */
    }
    this.onClose()
  }

  /** 連線中斷時由管理者呼叫 */
  markDisconnected(): void {
    if (this.closed) return
    this.flush()
    this.closed = true
    this.sink.exit(this.id, { reason: 'disconnected', code: null })
  }
}
