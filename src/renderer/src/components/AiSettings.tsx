import { useEffect, useState } from 'react'
import { KeyRound, Trash2, Zap } from 'lucide-react'
import type { AiKeyStatus, AiProvider, AiSettings as AiCfg } from '@shared/types'
import { runAi } from '../aiClient'
import { api, saveSettings, toast, useStore } from '../store'

const OPENAI_PRESETS: { label: string; url: string; model: string }[] = [
  { label: 'OpenAI', url: 'https://api.openai.com/v1', model: '例：gpt-5-mini' },
  { label: 'Google Gemini（OpenAI 相容端點）', url: 'https://generativelanguage.googleapis.com/v1beta/openai', model: '例：gemini-2.5-flash' },
  { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1', model: '例：anthropic/claude-haiku-5-5' },
  { label: 'Ollama（本機，免金鑰）', url: 'http://localhost:11434/v1', model: '例：qwen3:8b' },
  { label: 'LM Studio（本機，免金鑰）', url: 'http://localhost:1234/v1', model: '已載入的模型名稱' }
]

const KEY_LABEL: Record<AiKeyStatus['anthropic'], string> = {
  saved: '已儲存（加密）',
  env: '使用環境變數',
  none: '未設定'
}

/** 設定 → AI 翻譯與摘要：服務、API Key、模型與測試 */
export function AiSettingsSection(): React.JSX.Element {
  const ai = useStore((s) => s.settings.ai)
  const focusConn = useStore((s) => s.focusConnId)
  const [keys, setKeys] = useState<AiKeyStatus | null>(null)
  const [keyInput, setKeyInput] = useState('')
  const [testing, setTesting] = useState(false)
  const [testOut, setTestOut] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    api.ai.keyStatus().then(setKeys).catch(() => undefined)
  }, [])

  const set = (patch: Partial<AiCfg>): void => void saveSettings({ ai: { ...ai, ...patch } })
  const keyProvider: 'anthropic' | 'openai' | null = ai.provider === 'remote-cli' ? null : ai.provider
  const preset = OPENAI_PRESETS.find((p) => p.url === ai.openaiBaseUrl)

  const saveKey = async (): Promise<void> => {
    if (!keyProvider || !keyInput.trim()) return
    setKeys(await api.ai.setKey(keyProvider, keyInput.trim()))
    setKeyInput('')
    toast('API Key 已儲存', 'success')
  }

  const clearKey = async (): Promise<void> => {
    if (!keyProvider) return
    setKeys(await api.ai.setKey(keyProvider, null))
    toast('已清除 API Key', 'success')
  }

  const test = async (): Promise<void> => {
    setTesting(true)
    setTestOut(null)
    const conn = focusConn ? useStore.getState().conns[focusConn] : undefined
    try {
      const out = await runAi(
        'translate',
        'Hello! The build succeeded and all 42 tests passed. Next, I will refactor `src/auth.ts`.',
        conn?.status === 'connected' ? conn.id : undefined,
        (acc) => setTestOut({ ok: true, text: acc })
      ).promise
      setTestOut({ ok: true, text: out })
    } catch (e) {
      setTestOut({ ok: false, text: String((e as Error).message).replace(/^.*?\[\w+\]\s*/, '') })
    } finally {
      setTesting(false)
    }
  }

  return (
    <>
      <h4>AI 翻譯與摘要</h4>
      <label>
        使用的服務
        <select value={ai.provider} onChange={(e) => set({ provider: e.target.value as AiProvider })}>
          <option value="anthropic">Anthropic Claude API（API Key）</option>
          <option value="openai">OpenAI 相容 API（OpenAI、Gemini、OpenRouter、Ollama…）</option>
          <option value="remote-cli">遠端 Claude Code（claude -p，免 API Key，使用遠端已登入的帳號）</option>
        </select>
      </label>

      {ai.provider === 'openai' && (
        <>
          <label>
            服務商預設
            <select
              value={preset?.url ?? ''}
              onChange={(e) => {
                if (e.target.value) set({ openaiBaseUrl: e.target.value })
              }}
            >
              <option value="">（自訂）</option>
              {OPENAI_PRESETS.map((p) => (
                <option key={p.url} value={p.url}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Base URL
            <input value={ai.openaiBaseUrl} onChange={(e) => set({ openaiBaseUrl: e.target.value })} spellCheck={false} />
          </label>
        </>
      )}

      {keyProvider && (
        <label>
          <span className="key-label">
            <KeyRound size={13} /> {keyProvider === 'anthropic' ? 'Anthropic' : ''} API Key
            <span className={`chip ${keys?.[keyProvider] === 'none' ? '' : 'ok'}`}>
              {keys ? KEY_LABEL[keys[keyProvider]] : '…'}
              {keys?.[keyProvider] === 'env' ? `（${keyProvider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY'}）` : ''}
            </span>
          </span>
          <div className="input-btn">
            <input
              type="password"
              value={keyInput}
              placeholder={keyProvider === 'anthropic' ? 'sk-ant-…（在 console.anthropic.com 建立）' : 'sk-…'}
              onChange={(e) => setKeyInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void saveKey()}
              autoComplete="off"
            />
            <button className="btn" onClick={() => void saveKey()} disabled={!keyInput.trim()}>
              儲存
            </button>
            <button className="icon-btn danger" title="清除已儲存的金鑰" onClick={() => void clearKey()} disabled={keys?.[keyProvider] !== 'saved'}>
              <Trash2 size={14} />
            </button>
          </div>
        </label>
      )}

      {ai.provider === 'anthropic' && (
        <div className="row2">
          <label className="grow">
            模型
            <input value={ai.anthropicModel} list="yt-anthropic-models" onChange={(e) => set({ anthropicModel: e.target.value })} spellCheck={false} />
            <datalist id="yt-anthropic-models">
              <option value="claude-haiku-5-5">Haiku 5.5（快速、便宜，建議用於翻譯）</option>
              <option value="claude-sonnet-5-5">Sonnet 5.5</option>
              <option value="claude-opus-5-5">Opus 5.5</option>
            </datalist>
          </label>
          <label className="grow">
            Base URL（選填，公司／學校閘道才需要）
            <input value={ai.anthropicBaseUrl} placeholder="https://api.anthropic.com" onChange={(e) => set({ anthropicBaseUrl: e.target.value })} spellCheck={false} />
          </label>
        </div>
      )}

      {ai.provider === 'openai' && (
        <label>
          模型
          <input value={ai.openaiModel} placeholder={preset?.model ?? '模型名稱'} onChange={(e) => set({ openaiModel: e.target.value })} spellCheck={false} />
        </label>
      )}

      {ai.provider === 'remote-cli' && (
        <label>
          遠端指令（內容由 stdin 傳入，指示文字附加在最後）
          <input value={ai.remoteCommand} onChange={(e) => set({ remoteCommand: e.target.value })} spellCheck={false} />
          <span className="muted small">需先在遠端安裝並登入 Claude Code；可加上「--model haiku」加快速度。會計入遠端帳號的用量。</span>
        </label>
      )}

      <label className="check">
        <input type="checkbox" checked={ai.autoTranslateDefault} onChange={(e) => set({ autoTranslateDefault: e.target.checked })} />
        新開的 AI 代理分頁自動開啟 AI 助理並翻譯回覆
      </label>

      <div className="btn-row">
        <button className="btn btn-sm" onClick={() => void test()} disabled={testing}>
          <Zap size={13} /> {testing ? '測試中…' : '測試翻譯'}
        </button>
        <span className="muted small">API Key 以作業系統金鑰加密，只在本機主程序使用，不會送到遠端主機。</span>
      </div>
      {testOut && <div className={testOut.ok ? 'hint-box' : 'error-box inline'}>{testOut.text || '…'}</div>}
    </>
  )
}
