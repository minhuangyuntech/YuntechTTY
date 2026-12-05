import { useEffect, useMemo, useState } from 'react'
import { CheckCircle2, KeyRound, ListRestart, PlugZap, Trash2, XCircle, Zap } from 'lucide-react'
import type { AiKeyProvider, AiKeyStatus, AiModelInfo, AiProvider, AiSettings as AiCfg } from '@shared/types'
import { errorMessage } from '@shared/shell'
import { runAi } from '../aiClient'
import { api, saveSettings, toast, useStore } from '../store'
import { t as tt, tk } from '@shared/i18n'

const PROVIDERS: { value: AiProvider; label: string }[] = [
  { value: 'anthropic', label: 'Anthropic Claude API（API Key）' },
  { value: 'openrouter', label: tk('OpenRouter（一把 API Key 使用數百種模型，含免費模型）') },
  { value: 'openai', label: tk('OpenAI 相容 API（OpenAI、Gemini、Ollama、LM Studio…）') },
  { value: 'remote-cli', label: tk('遠端 Claude Code（claude -p，免 API Key，使用遠端已登入的帳號）') }
]

const OPENAI_PRESETS: { label: string; url: string; model: string }[] = [
  { label: 'OpenAI', url: 'https://api.openai.com/v1', model: tk('例：gpt-5-mini') },
  { label: tk('Google Gemini（OpenAI 相容端點）'), url: 'https://generativelanguage.googleapis.com/v1beta/openai', model: tk('例：gemini-2.5-flash') },
  { label: tk('Ollama（本機，免金鑰）'), url: 'http://localhost:11434/v1', model: tk('例：qwen3:8b') },
  { label: tk('LM Studio（本機，免金鑰）'), url: 'http://localhost:1234/v1', model: tk('已載入的模型名稱') }
]

const KEY_INFO: Record<AiKeyProvider, { name: string; env: string; placeholder: string }> = {
  anthropic: { name: 'Anthropic', env: 'ANTHROPIC_API_KEY', placeholder: tk('sk-ant-…（在 console.anthropic.com 建立）') },
  openrouter: { name: 'OpenRouter', env: 'OPENROUTER_API_KEY', placeholder: tk('sk-or-v1-…（在 openrouter.ai/keys 建立）') },
  openai: { name: '', env: 'OPENAI_API_KEY', placeholder: tk('sk-…（本機 Ollama／LM Studio 可留空）') }
}

const MODEL_FIELD = { anthropic: 'anthropicModel', openrouter: 'openrouterModel', openai: 'openaiModel' } as const
const BASE_FIELD = { anthropic: 'anthropicBaseUrl', openrouter: 'openrouterBaseUrl', openai: 'openaiBaseUrl' } as const
const BASE_DEFAULT: Record<AiKeyProvider, string> = {
  anthropic: 'https://api.anthropic.com',
  openrouter: 'https://openrouter.ai/api/v1',
  openai: 'https://api.openai.com/v1'
}

const KEY_LABEL: Record<AiKeyStatus['anthropic'], string> = {
  saved: tk('已儲存（加密）'),
  env: tk('使用環境變數'),
  none: tk('未設定')
}

const CUSTOM = '__custom__'

function isLocal(url: string): boolean {
  return /\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(url)
}

// ---------- 模型清單快取（依服務與網址，存在本機瀏覽器儲存區） ----------
function cacheKey(p: AiKeyProvider, base: string): string {
  return `yt.aiModels:${p}:${base}`
}
function readCache(p: AiKeyProvider, base: string): AiModelInfo[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(cacheKey(p, base)) ?? 'null') as { models?: AiModelInfo[] } | null
    return Array.isArray(v?.models) ? v.models : null
  } catch {
    return null
  }
}
function writeCache(p: AiKeyProvider, base: string, models: AiModelInfo[]): void {
  try {
    localStorage.setItem(cacheKey(p, base), JSON.stringify({ at: Date.now(), models }))
  } catch {
    /* 儲存區不可用時只保留在記憶體 */
  }
}

// ---------- 顯示格式 ----------
function price(n: number): string {
  return '$' + (n >= 10 ? n.toFixed(0) : n >= 1 ? n.toFixed(2).replace(/\.?0+$/, '') : n.toPrecision(2).replace(/\.?0+$/, ''))
}
function ctx(n?: number): string {
  if (!n) return ''
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M` : `${Math.round(n / 1000)}K`
}
function isFree(m: AiModelInfo): boolean {
  return m.promptPrice === 0 && m.completionPrice === 0
}
function optionLabel(p: AiKeyProvider, m: AiModelInfo): string {
  if (p !== 'openrouter') return m.name ? tt('{name}（{id}）', { name: m.name, id: m.id }) : m.id
  const bits = [m.id]
  if (isFree(m)) bits.push(tt('免費'))
  else if (m.promptPrice !== undefined && m.completionPrice !== undefined) bits.push(`${price(m.promptPrice)} / ${price(m.completionPrice)}`)
  if (m.contextLength) bits.push(ctx(m.contextLength))
  return bits.join('・')
}
function modelDetail(p: AiKeyProvider, m: AiModelInfo): string {
  const bits: string[] = []
  // 其他服務的名稱已顯示在選項中，只有 OpenRouter 另外列出
  if (m.name && p === 'openrouter') bits.push(m.name)
  if (m.contextLength) bits.push(tt('上下文 {ctx} tokens', { ctx: ctx(m.contextLength) }))
  if (isFree(m)) bits.push(tt('免費（有每日次數限制）'))
  else if (m.promptPrice !== undefined && m.completionPrice !== undefined)
    bits.push(tt('每百萬 tokens：輸入 {price}、輸出 {price2}', { price: price(m.promptPrice), price2: price(m.completionPrice) }))
  return bits.join('・')
}
function matches(m: AiModelInfo, terms: string[]): boolean {
  const hay = `${m.id} ${m.name ?? ''} ${isFree(m) ? tt('free 免費') : ''}`.toLowerCase()
  return terms.every((t) => hay.includes(t))
}

/** 設定 → AI 翻譯與摘要：服務、API Key（測試連線）、模型（載入清單後下拉選擇） */
export function AiSettingsSection(): React.JSX.Element {
  const ai = useStore((s) => s.settings.ai)
  const focusConn = useStore((s) => s.focusConnId)
  const [keys, setKeys] = useState<AiKeyStatus | null>(null)
  const [keyInput, setKeyInput] = useState('')
  const [busy, setBusy] = useState<'test' | 'models' | null>(null)
  const [probe, setProbe] = useState<{ ok: boolean; text: string } | null>(null)
  const [models, setModels] = useState<AiModelInfo[] | null>(null)
  const [filter, setFilter] = useState('')
  const [custom, setCustom] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testOut, setTestOut] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    api.ai.keyStatus().then(setKeys).catch(() => undefined)
  }, [])

  const set = (patch: Partial<AiCfg>): void => void saveSettings({ ai: { ...ai, ...patch } })
  const kp: AiKeyProvider | null = ai.provider === 'remote-cli' ? null : ai.provider
  const model = kp ? ai[MODEL_FIELD[kp]] : ''
  const baseRaw = kp ? ai[BASE_FIELD[kp]] : ''
  const base = kp ? baseRaw.trim() || BASE_DEFAULT[kp] : ''
  const preset = OPENAI_PRESETS.find((p) => p.url === ai.openaiBaseUrl)

  // 切換服務或網址時，改用該服務的快取清單
  useEffect(() => {
    setModels(kp ? readCache(kp, base) : null)
    setProbe(null)
    setFilter('')
    setCustom(false)
  }, [kp, base])

  const setModel = (id: string): void => {
    if (kp) set({ [MODEL_FIELD[kp]]: id } as Partial<AiCfg>)
  }

  const gotModels = (list: AiModelInfo[]): void => {
    if (!kp) return
    setModels(list)
    writeCache(kp, base, list)
    setCustom(false)
    setFilter('')
  }

  const override = (): { apiKey?: string; baseUrl: string } => ({ apiKey: keyInput.trim() || undefined, baseUrl: base })

  const canTest = !!kp && (!!keyInput.trim() || (keys ? keys[kp] !== 'none' : true) || (kp === 'openai' && isLocal(base)))

  const testConn = async (): Promise<void> => {
    if (!kp) return
    setBusy('test')
    setProbe(null)
    try {
      const r = await api.ai.testConnection(kp, override())
      setProbe({ ok: r.ok, text: r.message })
      if (!r.ok) return
      if (r.models) gotModels(r.models)
      // 驗證成功的新金鑰直接儲存，省去再按一次「儲存」
      if (keyInput.trim()) {
        setKeys(await api.ai.setKey(kp, keyInput.trim()))
        setKeyInput('')
        toast(tt('API Key 驗證成功並已儲存'), 'success')
      }
    } catch (e) {
      setProbe({ ok: false, text: errorMessage(e).replace(/^\[\w+\]\s*/, '') })
    } finally {
      setBusy(null)
    }
  }

  const loadModels = async (): Promise<void> => {
    if (!kp) return
    setBusy('models')
    setProbe(null)
    try {
      const list = await api.ai.listModels(kp, override())
      gotModels(list)
      setProbe({
        ok: true,
        text: list.length ? tt('已載入 {length} 個模型，請從下拉選單選擇。', { length: list.length }) : tt('服務沒有回傳任何模型，請直接輸入模型名稱。')
      })
      if (!list.length) setCustom(true)
    } catch (e) {
      setProbe({ ok: false, text: errorMessage(e).replace(/^\[\w+\]\s*/, '') })
    } finally {
      setBusy(null)
    }
  }

  const saveKey = async (): Promise<void> => {
    if (!kp || !keyInput.trim()) return
    setKeys(await api.ai.setKey(kp, keyInput.trim()))
    setKeyInput('')
    toast(tt('API Key 已儲存'), 'success')
  }

  const clearKey = async (): Promise<void> => {
    if (!kp) return
    setKeys(await api.ai.setKey(kp, null))
    setProbe(null)
    toast(tt('已清除 API Key'), 'success')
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

  // 下拉選單內容：依篩選字詞過濾；目前選用的模型永遠保留在清單中
  const { shown, matchCount } = useMemo(() => {
    if (!models) return { shown: [], matchCount: 0 }
    const terms = filter.toLowerCase().split(/\s+/).filter(Boolean)
    const list = terms.length ? models.filter((m) => matches(m, terms)) : models
    if (model && !list.some((m) => m.id === model)) {
      const cur = models.find((m) => m.id === model)
      return { shown: [cur ?? { id: model }, ...list], matchCount: list.length }
    }
    return { shown: list, matchCount: list.length }
  }, [models, filter, model])
  const selected = models?.find((m) => m.id === model)
  const freeCount = useMemo(() => (models ?? []).filter(isFree).length, [models])
  const usePicker = !!models && models.length > 0 && !custom

  return (
    <>
      <h4>{tt('AI 翻譯與摘要')}</h4>
      <label>
        {tt('使用的服務')}
        <select value={ai.provider} onChange={(e) => set({ provider: e.target.value as AiProvider })}>
          {PROVIDERS.map((p) => (
            <option key={p.value} value={p.value}>
              {tt(p.label)}
            </option>
          ))}
        </select>
      </label>

      {ai.provider === 'openai' && (
        <>
          <label>
            {tt('服務商預設')}
            <select
              value={preset?.url ?? ''}
              onChange={(e) => {
                if (e.target.value) set({ openaiBaseUrl: e.target.value })
              }}
            >
              <option value="">{tt('（自訂）')}</option>
              {OPENAI_PRESETS.map((p) => (
                <option key={p.url} value={p.url}>
                  {tt(p.label)}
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

      {kp && (
        <div className="ai-key-block">
          <label>
            <span className="key-label">
              <KeyRound size={13} /> {KEY_INFO[kp].name} API Key
              <span className={`chip ${keys?.[kp] === 'none' ? '' : 'ok'}`}>
                {keys ? (keys[kp] === 'saved' && !keys.encryptionAvailable ? tt('已儲存（本次執行有效）') : tt(KEY_LABEL[keys[kp]])) : '…'}
                {keys?.[kp] === 'env' ? tt('（{env}）', { env: KEY_INFO[kp].env }) : ''}
              </span>
            </span>
            <div className="input-btn">
              <input
                type="password"
                value={keyInput}
                placeholder={keys && keys[kp] !== 'none' ? tt('輸入新的金鑰以取代目前的金鑰') : tt(KEY_INFO[kp].placeholder)}
                onChange={(e) => setKeyInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void testConn()}
                autoComplete="off"
                spellCheck={false}
              />
              <button
                className="btn"
                onClick={() => void testConn()}
                disabled={!canTest || !!busy}
                title={tt('驗證金鑰與網路連線並載入模型清單（不呼叫模型、不產生費用）；新金鑰驗證成功後自動儲存')}
              >
                <PlugZap size={14} /> {busy === 'test' ? tt('測試中…') : tt('測試連線')}
              </button>
              <button className="btn" onClick={() => void saveKey()} disabled={!keyInput.trim()}>
                {tt('儲存')}
              </button>
              <button className="icon-btn danger" title={tt('清除已儲存的金鑰')} onClick={() => void clearKey()} disabled={keys?.[kp] !== 'saved'}>
                <Trash2 size={14} />
              </button>
            </div>
          </label>
          {probe && (
            <div className={`probe-result ${probe.ok ? 'ok' : 'err'}`} role="status">
              {probe.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
              <span>{probe.text}</span>
            </div>
          )}
        </div>
      )}

      {kp && (
        <label>
          <span>
            {tt('模型')}
            {models && models.length > 0 && (
              <span className="muted small">
                {' '}
                {tt('（清單 {length} 個{v}）', { length: models.length, v: kp === 'openrouter' && freeCount ? tt('，其中免費 {freeCount} 個', { freeCount }) : '' })}
              </span>
            )}
          </span>
          {usePicker && models.length > 15 && (
            <input
              className="model-filter"
              value={filter}
              placeholder={kp === 'openrouter' ? tt('篩選模型，例如：claude、gpt、gemini、free（多個字詞以空白分隔）') : tt('篩選模型')}
              onChange={(e) => setFilter(e.target.value)}
              spellCheck={false}
            />
          )}
          <div className="input-btn">
            {usePicker ? (
              <select
                className="model-select"
                value={model || ''}
                onChange={(e) => {
                  if (e.target.value === CUSTOM) setCustom(true)
                  else setModel(e.target.value)
                }}
              >
                {!model && <option value="">{tt('（請選擇模型）')}</option>}
                {shown.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id === model && !selected ? tt('{id}（目前設定，不在清單中）', { id: m.id }) : optionLabel(kp, m)}
                  </option>
                ))}
                {filter && matchCount === 0 && <option disabled>{tt('（沒有符合「{filter}」的模型）', { filter })}</option>}
                <option value={CUSTOM}>{tt('自訂模型名稱…')}</option>
              </select>
            ) : (
              <input
                value={model}
                list={kp === 'anthropic' ? 'yt-anthropic-models' : undefined}
                placeholder={
                  kp === 'openrouter'
                    ? tt('例：anthropic/claude-haiku-5-5（可按「載入可用模型」挑選）')
                    : kp === 'openai'
                      ? (preset ? tt(preset.model) : tt('模型名稱'))
                      : 'claude-haiku-5-5'
                }
                onChange={(e) => setModel(e.target.value)}
                spellCheck={false}
              />
            )}
            {custom && models && models.length > 0 && (
              <button className="btn" onClick={() => setCustom(false)}>
                {tt('從清單選擇')}
              </button>
            )}
            <button
              className="btn"
              onClick={() => void loadModels()}
              disabled={!!busy || (kp !== 'openrouter' && !canTest)}
              title={kp === 'openrouter' ? tt('從 OpenRouter 取得最新模型清單（不需金鑰）') : tt('使用目前的金鑰取得服務提供的模型清單')}
            >
              <ListRestart size={14} /> {busy === 'models' ? tt('載入中…') : tt('載入可用模型')}
            </button>
          </div>
          <datalist id="yt-anthropic-models">
            <option value="claude-haiku-5-5">{tt('Haiku 5.5（快速、便宜，建議用於翻譯）')}</option>
            <option value="claude-sonnet-5-5">Sonnet 5.5</option>
            <option value="claude-opus-5-5">Opus 5.5</option>
          </datalist>
          {usePicker && selected && modelDetail(kp, selected) && <span className="muted small">{modelDetail(kp, selected)}</span>}
          {kp === 'openrouter' && (
            <span className="muted small">
              {tt('價格為每百萬 tokens 的「輸入 / 輸出」費用（美元）。翻譯建議選快速、便宜的模型；免費模型（:free）有每日次數限制。')}
            </span>
          )}
        </label>
      )}

      {(kp === 'anthropic' || kp === 'openrouter') && (
        <label>
          {tt('Base URL（選填，{v}）', { v: kp === 'anthropic' ? tt('公司／學校閘道才需要') : tt('一般不需更改') })}
          <input
            value={baseRaw}
            placeholder={BASE_DEFAULT[kp]}
            onChange={(e) => set({ [BASE_FIELD[kp]]: e.target.value } as Partial<AiCfg>)}
            spellCheck={false}
          />
        </label>
      )}

      {ai.provider === 'remote-cli' && (
        <label>
          {tt('遠端指令（內容由 stdin 傳入，指示文字附加在最後）')}
          <input value={ai.remoteCommand} onChange={(e) => set({ remoteCommand: e.target.value })} spellCheck={false} />
          <span className="muted small">{tt('需先在遠端安裝並登入 Claude Code；可加上「--model haiku」加快速度。會計入遠端帳號的用量。')}</span>
        </label>
      )}

      <label className="check">
        <input type="checkbox" checked={ai.autoTranslateDefault} onChange={(e) => set({ autoTranslateDefault: e.target.checked })} />
        {tt('新開的 AI 代理分頁自動開啟 AI 助理並翻譯回覆')}
      </label>
      <label className="check">
        <input type="checkbox" checked={ai.redactSecrets !== false} onChange={(e) => set({ redactSecrets: e.target.checked })} />
        {tt('送出前遮蔽敏感資訊（登入與 sudo 密碼、API Key、Token、私鑰、password=… 的值）')}
      </label>
      <span className="muted small">
        {tt('隱私：翻譯、摘要與指令助手會把終端機畫面或代理回覆送到上面選擇的服務（遠端 Claude Code 模式則經由遠端主機送出），請依所屬單位的規定使用。遮蔽只能攔下常見格式，請勿在畫面上顯示不能外流的資料。')}
      </span>

      <div className="btn-row">
        <button className="btn btn-sm" onClick={() => void test()} disabled={testing}>
          <Zap size={13} /> {testing ? tt('測試中…') : tt('測試翻譯')}
        </button>
        <span className="muted small">
          {tt('「測試連線」只驗證金鑰與網路，不會呼叫模型；「測試翻譯」會以所選模型實際翻譯一句話。API Key 以作業系統金鑰加密，只在本機使用，不會送到遠端主機。')}
        </span>
      </div>
      {testOut && <div className={testOut.ok ? 'hint-box' : 'error-box inline'}>{testOut.text || '…'}</div>}
    </>
  )
}
