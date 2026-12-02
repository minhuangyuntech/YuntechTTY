import type { TermExitInfo } from '@shared/types'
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
