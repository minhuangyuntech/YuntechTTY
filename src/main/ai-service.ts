import { net } from 'electron'
import type { AiKeyStatus, AiRunRequest } from '@shared/types'
import { DEFAULT_ANTHROPIC_BASE, DEFAULT_OPENAI_BASE, runAiTask, type AiCallConfig, type FetchLike } from './core/ai'
import { YtError } from './core/errors'
import type { Core } from './core/manager'
import type { Store } from './store'

/** AI 翻譯與摘要：讀取設定與 API Key，呼叫 API（或遠端 CLI），並把串流片段送回介面 */
export class AiService {
  private runs = new Map<string, AbortController>()

  constructor(
    private store: Store,
    private core: Core,
    private send: (channel: string, ...args: unknown[]) => void
  ) {}

  keyStatus(): AiKeyStatus {
    return {
      anthropic: this.store.getAiKey('anthropic').source,
      openai: this.store.getAiKey('openai').source,
      encryptionAvailable: this.store.encryptionAvailable
    }
  }

  setKey(provider: 'anthropic' | 'openai', key: string | null): AiKeyStatus {
    this.store.setAiKey(provider, key)
    return this.keyStatus()
  }

  private config(): AiCallConfig {
    const ai = this.store.settings.ai
    if (ai.provider === 'anthropic')
      return {
        provider: 'anthropic',
        model: ai.anthropicModel || 'claude-haiku-5-5',
        baseUrl: ai.anthropicBaseUrl || DEFAULT_ANTHROPIC_BASE,
        apiKey: this.store.getAiKey('anthropic').key
      }
    if (ai.provider === 'openai')
      return {
        provider: 'openai',
        model: ai.openaiModel,
        baseUrl: ai.openaiBaseUrl || DEFAULT_OPENAI_BASE,
        apiKey: this.store.getAiKey('openai').key
      }
    return { provider: 'remote-cli', model: '', baseUrl: '', remoteCommand: ai.remoteCommand || 'claude -p' }
  }

  async run(reqId: string, req: AiRunRequest): Promise<string> {
    const ctrl = new AbortController()
    this.runs.set(reqId, ctrl)
    const cfg = this.config()
    // 使用 Electron net.fetch：會套用系統的 Proxy 設定（校園／公司網路常需要）
    const fetchImpl: FetchLike = (url, init) => net.fetch(url, init as RequestInit) as ReturnType<FetchLike>
    try {
      if (!req.text.trim()) throw new YtError('AI_EMPTY', '沒有可處理的內容')
      return await runAiTask(cfg, req.task, req.text, {
        fetch: fetchImpl,
        signal: ctrl.signal,
        onDelta: (t) => this.send('ai:delta', reqId, t),
        runRemote: (command, instruction, stdin, onOut, signal) => {
          if (!req.connId) throw new YtError('AI_REMOTE', '遠端代理模式需要在已連線的分頁中使用')
          return this.core.runRemoteAi(req.connId, command, instruction, stdin, onOut, signal)
        }
      })
    } catch (e) {
      if (ctrl.signal.aborted) throw new YtError('CANCELED', '已取消')
      throw e
    } finally {
      this.runs.delete(reqId)
    }
  }

  cancel(reqId: string): void {
    this.runs.get(reqId)?.abort()
  }
}
