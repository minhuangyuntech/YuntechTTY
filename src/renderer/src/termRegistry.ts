import type { Terminal } from '@xterm/xterm'
import type { TermExitInfo } from '@shared/types'
import { sanitizePaste } from '@shared/text'
import { api } from './store'

/** 把主程序送來的終端機資料分派給對應的 xterm 實例；尚未註冊者先暫存 */
interface Handler {
  data(d: Uint8Array): void
  exit?(info: TermExitInfo): void
}

const handlers = new Map<string, Handler>()
const pending = new Map<string, Uint8Array[]>()

api.term.onData((id, d) => {
  const h = handlers.get(id)
  if (h) h.data(d)
  else {
    const q = pending.get(id) ?? []
    q.push(d)
    pending.set(id, q)
  }
})

api.term.onExit((id, info) => handlers.get(id)?.exit?.(info))

export function registerTerm(id: string, h: Handler): () => void {
  handlers.set(id, h)
  const q = pending.get(id)
  if (q) {
    pending.delete(id)
    for (const d of q) h.data(d)
  }
  return () => {
    if (handlers.get(id) === h) handlers.delete(id)
  }
}

// ---- xterm 實例（指令助手插入指令、讀取選取文字／畫面用）----
const xterms = new Map<string, Terminal>()

export function registerXterm(id: string, term: Terminal): () => void {
  xterms.set(id, term)
  return () => {
    if (xterms.get(id) === term) xterms.delete(id)
  }
}

export function getXterm(id: string): Terminal | undefined {
  return xterms.get(id)
}

/** 清理後再貼上（移除 ESC 等控制字元與雙向控制字元，避免提前結束 bracketed paste 而被直接執行） */
export function safePaste(t: Terminal, text: string): void {
  const clean = sanitizePaste(text)
  if (clean) t.paste(clean)
}

/** 把文字貼進終端機（多行時使用 bracketed paste，不會逐行執行）；run=true 時再送出 Enter */
export function pasteToTerminal(id: string, text: string, run: boolean): boolean {
  const t = xterms.get(id)
  if (!t) return false
  safePaste(t, text)
  if (run) setTimeout(() => api.term.write(id, '\r'), 80)
  t.focus()
  return true
}

/** 終端機緩衝區最後 n 行的純文字 */
export function terminalText(id: string, lines = 300): string {
  const t = xterms.get(id)
  if (!t) return ''
  const b = t.buffer.active
  const out: string[] = []
  for (let i = Math.max(0, b.length - lines); i < b.length; i++) out.push(b.getLine(i)?.translateToString(true) ?? '')
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}
