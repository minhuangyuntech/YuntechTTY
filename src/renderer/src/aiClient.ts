import type { AiTask } from '@shared/types'
import { api, uid } from './store'

/** 把主程序送來的 AI 串流片段分派給對應的請求 */
const listeners = new Map<string, (t: string) => void>()
api.ai.onDelta((reqId, text) => listeners.get(reqId)?.(text))

export interface AiJob {
  reqId: string
  promise: Promise<string>
  cancel(): void
}

export function runAi(task: AiTask, text: string, connId: string | undefined, onDelta: (accumulated: string) => void): AiJob {
  const reqId = uid()
  let acc = ''
  listeners.set(reqId, (t) => {
    acc += t
    onDelta(acc)
  })
  const promise = api.ai.run(reqId, { task, text, connId }).finally(() => listeners.delete(reqId))
  return { reqId, promise, cancel: () => void api.ai.cancel(reqId) }
}
