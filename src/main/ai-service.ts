import { net } from 'electron'
import type { AiKeyProvider, AiKeyStatus, AiModelInfo, AiProbeOverride, AiProvider, AiRunRequest, AiTestResult } from '@shared/types'
import { errorMessage } from '@shared/shell'
import {
  DEFAULT_ANTHROPIC_BASE,
  DEFAULT_OPENAI_BASE,
  DEFAULT_OPENROUTER_BASE,
  listModels,
  redactSecrets,
  runAiTask,
  testConnection,
  type AiCallConfig,
  type FetchLike
} from './core/ai'
import { YtError } from './core/errors'
import type { Core } from './core/manager'
import type { Store } from './store'
import { t as tt } from '@shared/i18n'

/** 連線測試／載入模型的逾時 */
const PROBE_TIMEOUT_MS = 20000

// 使用 Electron net.fetch：會套用系統的 Proxy 設定（校園／公司網路常需要）
const fetchImpl: FetchLike = (url, init) => net.fetch(url, init as RequestInit) as ReturnType<FetchLike>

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
      openrouter: this.store.getAiKey('openrouter').source,
      openai: this.store.getAiKey('openai').source,
      encryptionAvailable: this.store.encryptionAvailable
    }
  }

  setKey(provider: AiKeyProvider, key: string | null): AiKeyStatus {
    this.store.setAiKey(provider, key)
    return this.keyStatus()
  }

  /** 依目前設定組出呼叫參數；override 用於「測試連線」時尚未儲存的金鑰或網址 */
  private config(provider: AiProvider = this.store.settings.ai.provider, override: AiProbeOverride = {}): AiCallConfig {
    const ai = this.store.settings.ai
    const key = (p: AiKeyProvider): string | undefined => override.apiKey?.trim() || this.store.getAiKey(p).key
    const url = (v: string, d: string): string => override.baseUrl?.trim() || v || d
    if (provider === 'anthropic')
      return { provider, model: ai.anthropicModel, baseUrl: url(ai.anthropicBaseUrl, DEFAULT_ANTHROPIC_BASE), apiKey: key('anthropic') }
    if (provider === 'openrouter')
      return { provider, model: ai.openrouterModel, baseUrl: url(ai.openrouterBaseUrl, DEFAULT_OPENROUTER_BASE), apiKey: key('openrouter') }
    if (provider === 'openai')
      return { provider, model: ai.openaiModel, baseUrl: url(ai.openaiBaseUrl, DEFAULT_OPENAI_BASE), apiKey: key('openai') }
    return { provider: 'remote-cli', model: '', baseUrl: '', remoteCommand: ai.remoteCommand || 'claude -p' }
  }

  async listModels(provider: AiKeyProvider, override?: AiProbeOverride): Promise<AiModelInfo[]> {
    const signal = AbortSignal.timeout(PROBE_TIMEOUT_MS)
    return listModels(this.config(provider, override), { fetch: fetchImpl, signal })
  }

  /** 測試連線：成功或失敗都回傳結果（失敗訊息給使用者看），不丟例外 */
  async testConnection(provider: AiKeyProvider, override?: AiProbeOverride): Promise<AiTestResult> {
    const signal = AbortSignal.timeout(PROBE_TIMEOUT_MS)
    try {
      const r = await testConnection(this.config(provider, override), { fetch: fetchImpl, signal })
      return { ok: true, message: r.warning ? `${r.message}\n${r.warning}` : r.message, models: r.models }
    } catch (e) {
      return { ok: false, message: errorMessage(e).replace(/^\[\w+\]\s*/, '') }
    }
  }

  async run(reqId: string, req: AiRunRequest): Promise<string> {
    const ctrl = new AbortController()
    this.runs.set(reqId, ctrl)
    const cfg = this.config()
    try {
      if (!req.text.trim()) throw new YtError('AI_EMPTY', tt('沒有可處理的內容'))
      // 隱私：送出前遮蔽已知密碼與常見金鑰格式（設定可關閉）
      const text =
        this.store.settings.ai.redactSecrets === false
          ? req.text
          : redactSecrets(req.text, req.connId ? this.core.knownSecrets(req.connId) : []).text
      return await runAiTask(cfg, req.task, text, {
        fetch: fetchImpl,
        signal: ctrl.signal,
        onDelta: (t) => this.send('ai:delta', reqId, t),
        runRemote: (command, instruction, stdin, onOut, signal) => {
          if (!req.connId) throw new YtError('AI_REMOTE', tt('遠端代理模式需要在已連線的分頁中使用'))
          return this.core.runRemoteAi(req.connId, command, instruction, stdin, onOut, signal)
        }
      })
    } catch (e) {
      if (ctrl.signal.aborted) throw new YtError('CANCELED', tt('已取消'))
      throw e
    } finally {
      this.runs.delete(reqId)
    }
  }

  cancel(reqId: string): void {
    this.runs.get(reqId)?.abort()
  }
}
