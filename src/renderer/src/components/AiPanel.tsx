import { useCallback, useEffect, useRef, useState } from 'react'
import { Copy, Eye, EyeOff, FileText, Languages, RefreshCw, Send, Settings as Gear, Sparkles, Square, Trash2, X } from 'lucide-react'
import { mostlyChinese } from '@shared/text'
import type { AiKeyStatus, TranscriptCursor, TranscriptMessage } from '@shared/types'
import { runAi, type AiJob } from '../aiClient'
import { api, toast, toastError, uid, updateTerm, useStore, type TerminalTab } from '../store'
import { Markdown } from './Markdown'
import { getLang, t as tt } from '@shared/i18n'

const TRANSCRIPT_AGENTS: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', pi: 'pi' }
type Source = 'claude' | 'codex' | 'pi' | 'screen'

interface Item {
  id: string
  kind: 'reply' | 'selection' | 'screen'
  original: string
  translated: string
  status: 'queued' | 'running' | 'done' | 'skipped' | 'error'
  error?: string
  ts: number
  showOriginal?: boolean
}

/** 摘要下方的追問：一問一答 */
interface Qa {
  id: string
  question: string
  answer: string
  status: 'running' | 'done' | 'error'
  error?: string
  ts: number
}

/** 追問時送出的內容上限：紀錄保留最近 8 萬字元、最近 6 則問答，每則回答最多 4000 字元 */
const ASK_MATERIAL_CHARS = 80000
const ASK_HISTORY = 6
const ASK_ANSWER_CHARS = 4000

function errText(e: unknown): string {
  return String((e as Error)?.message ?? e)
    .replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    .replace(/^\[\w+\]\s*/, '')
}

export function useAiStatus(): { label: string; ready: boolean; warn?: string } {
  const ai = useStore((s) => s.settings.ai)
  const settingsOpen = useStore((s) => s.settingsOpen)
  const [keys, setKeys] = useState<AiKeyStatus | null>(null)
  useEffect(() => {
    if (!settingsOpen) api.ai.keyStatus().then(setKeys).catch(() => undefined)
  }, [settingsOpen])
  if (ai.provider === 'remote-cli') return { label: tt('遠端 {remoteCommand}', { remoteCommand: ai.remoteCommand }), ready: true }
  if (ai.provider === 'anthropic') {
    const ok = keys ? keys.anthropic !== 'none' : true
    return { label: `Claude API・${ai.anthropicModel}`, ready: ok, warn: ok ? undefined : tt('尚未設定 Anthropic API Key') }
  }
  if (ai.provider === 'openrouter') {
    const ok = keys ? keys.openrouter !== 'none' : true
    return {
      label: `OpenRouter・${ai.openrouterModel || tt('（未選擇模型）')}`,
      ready: ok && !!ai.openrouterModel,
      warn: !ok ? tt('尚未設定 OpenRouter API Key') : !ai.openrouterModel ? tt('尚未選擇模型（設定 → 載入可用模型）') : undefined
    }
  }
  const ok = (keys ? keys.openai !== 'none' : true) || /localhost|127\.0\.0\.1/.test(ai.openaiBaseUrl)
  return {
    label: tt('OpenAI 相容・{v}', { v: ai.openaiModel || tt('（未設定模型）') }),
    ready: ok && !!ai.openaiModel,
    warn: !ai.openaiModel ? tt('尚未設定模型名稱') : ok ? undefined : tt('尚未設定 API Key')
  }
}

/** 終端機右側的 AI 助理：自動翻譯代理回覆為繁體中文、產生工作階段摘要並可追問 */
export function AiPanel({
  tab,
  getScreenText,
  getSelection
}: {
  tab: TerminalTab
  getScreenText(): string
  getSelection(): string
}): React.JSX.Element {
  const conn = useStore((s) => s.conns[tab.connId])
  const autoDefault = useStore((s) => s.settings.ai.autoTranslateDefault)
  const status = useAiStatus()
  const [mode, setMode] = useState<'translate' | 'summary'>('translate')
  const [source, setSource] = useState<Source>(tab.agentId && tab.agentId in TRANSCRIPT_AGENTS ? (tab.agentId as Source) : 'screen')
  const [auto, setAuto] = useState(autoDefault && source !== 'screen')
  const [items, setItems] = useState<Item[]>([])
  const [file, setFile] = useState<string | null>(null)
  const [summary, setSummary] = useState<{ text: string; status: 'idle' | 'running' | 'done' | 'error'; error?: string; basis?: string }>({
    text: '',
    status: 'idle'
  })
  const [qa, setQa] = useState<Qa[]>([])
  const [question, setQuestion] = useState('')
  const askJob = useRef<AiJob | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(false)
  const cursorRef = useRef<TranscriptCursor | null>(null)
  const seenRef = useRef(new Set<string>())
  const queueRef = useRef<{ id: string; text: string }[]>([])
  const busyRef = useRef(false)
  const jobRef = useRef<AiJob | null>(null)
  const summaryJob = useRef<AiJob | null>(null)
  const connected = conn?.status === 'connected'
  const transcriptSource = source !== 'screen'
  /** 讀紀錄需要連線；畫面內容則離線也能用 */
  const askable = connected || source === 'screen'

  const patch = (id: string, p: Partial<Item>): void => setItems((list) => list.map((x) => (x.id === id ? { ...x, ...p } : x)))

  // 依序翻譯佇列中的項目
  const pump = useCallback(async () => {
    if (busyRef.current) return
    const next = queueRef.current.shift()
    if (!next) return
    busyRef.current = true
    patch(next.id, { status: 'running', translated: '' })
    const job = runAi('translate', next.text, tab.connId, (acc) => patch(next.id, { translated: acc }))
    jobRef.current = job
    try {
      const out = await job.promise
      patch(next.id, { status: 'done', translated: out })
    } catch (e) {
      patch(next.id, { status: 'error', error: errText(e) })
    }
    jobRef.current = null
    busyRef.current = false
    void pump()
  }, [tab.connId])

  const enqueue = useCallback(
    (kind: Item['kind'], text: string, id = `${kind}:${Date.now()}:${Math.random()}`, ts = Date.now()) => {
      const trimmed = text.trim()
      if (!trimmed) return
      const skip = mostlyChinese(trimmed)
      const item: Item = { id, kind, original: trimmed, translated: skip ? trimmed : '', status: skip ? 'skipped' : 'queued', ts }
      setItems((list) => [item, ...list].slice(0, 60))
      if (!skip) {
        queueRef.current.push({ id, text: trimmed })
        setTimeout(() => void pump(), 0)
      }
    },
    [pump]
  )

  const readTranscript = useCallback(
    async (cursor: TranscriptCursor | null) => {
      const r = await api.ai.transcript(tab.connId, { agentId: source, cwd: tab.cwd, tmuxSession: tab.tmuxSession, cursor })
      setFile(r.file)
      return r
    },
    [tab.connId, tab.cwd, tab.tmuxSession, source]
  )

  // 自動翻譯：每 4 秒讀一次工作階段紀錄的新內容
  useEffect(() => {
    if (!auto || !transcriptSource || !connected) return
    let stop = false
    const poll = async (): Promise<void> => {
      try {
        const first = cursorRef.current === null
        const r = await readTranscript(cursorRef.current)
        if (stop) return
        const replies = r.messages.filter((m) => m.role === 'assistant' && !seenRef.current.has(m.id))
        // 第一次（或換了新的紀錄檔）只翻譯最近一則，避免一次翻譯大量舊內容
        const fresh = first || r.fresh
        const take = fresh ? replies.slice(-1) : replies
        for (const m of replies) seenRef.current.add(m.id)
        for (const m of take) enqueue('reply', m.text, m.id, m.ts ?? Date.now())
        cursorRef.current = r.cursor
      } catch {
        /* 暫時性錯誤：下次再試 */
      }
    }
    void poll()
    const t = setInterval(poll, 4000)
    return () => {
      stop = true
      clearInterval(t)
    }
  }, [auto, transcriptSource, connected, readTranscript, enqueue])

  // 切換來源時重置
  useEffect(() => {
    cursorRef.current = null
    seenRef.current = new Set()
    setFile(null)
    if (source === 'screen') setAuto(false)
  }, [source])

  const screenText = async (lines = 120): Promise<string> => {
    if (tab.tmuxSession && connected) {
      try {
        return await api.ai.tmuxCapture(tab.connId, tab.tmuxSession, lines)
      } catch {
        /* 改用畫面緩衝 */
      }
    }
    return getScreenText().split('\n').slice(-lines).join('\n')
  }

  const translateLatest = async (): Promise<void> => {
    try {
      if (transcriptSource) {
        const r = await readTranscript(null)
        const last = [...r.messages].reverse().find((m) => m.role === 'assistant')
        if (!last) return toast(tt('找不到 {v} 的回覆紀錄，改用「翻譯畫面」試試', { v: TRANSCRIPT_AGENTS[source] }), 'warn')
        seenRef.current.add(last.id)
        enqueue('reply', last.text, `${last.id}:${Date.now()}`, last.ts)
      } else enqueue('screen', await screenText(60))
    } catch (e) {
      toastError(e, tt('讀取失敗'))
    }
  }

  const translateSelection = (): void => {
    const sel = getSelection()
    if (!sel.trim()) return toast(tt('請先在終端機中選取要翻譯的文字'), 'info')
    enqueue('selection', sel)
  }

  const formatTranscript = (msgs: TranscriptMessage[]): string =>
    msgs.map((m) => `${m.role === 'user' ? tt('【使用者】') : tt('【代理】')}\n${m.text}`).join('\n\n')

  /** 摘要與追問的依據：代理的工作階段紀錄，讀不到時改用終端機畫面 */
  const gatherMaterial = async (): Promise<{ input: string; basis: string }> => {
    if (transcriptSource) {
      const r = await readTranscript(null)
      if (r.messages.length)
        return {
          input: formatTranscript(r.messages),
          basis: tt('{v} 紀錄 {length} 則', { v: TRANSCRIPT_AGENTS[source], length: r.messages.length })
        }
    }
    return { input: await screenText(1500), basis: tt('終端機畫面內容') }
  }

  const summarize = async (): Promise<void> => {
    summaryJob.current?.cancel()
    setSummary({ text: '', status: 'running' })
    try {
      const { input, basis } = await gatherMaterial()
      const job = runAi('summary', input, tab.connId, (acc) => setSummary({ text: acc, status: 'running', basis }))
      summaryJob.current = job
      const out = await job.promise
      setSummary({ text: out, status: 'done', basis })
    } catch (e) {
      const msg = errText(e)
      setSummary((s) => ({ ...s, status: msg.includes(tt('已取消')) ? 'done' : 'error', error: msg }))
    } finally {
      summaryJob.current = null
    }
  }

  const patchQa = (id: string, p: Partial<Qa>): void => setQa((list) => list.map((x) => (x.id === id ? { ...x, ...p } : x)))
  const asking = qa.some((x) => x.status === 'running')

  /**
   * 追問：每次重新讀取紀錄（代理可能還在工作），連同摘要、最近幾則問答與問題一起送出。
   * retryId：重試失敗的那一則，沿用原本的位置
   */
  const askQuestion = async (text: string, retryId?: string): Promise<void> => {
    const q = text.trim()
    if (!q || askJob.current) return
    const id = retryId ?? uid()
    const history = qa.filter((x) => x.status === 'done' && x.answer && x.id !== id).slice(-ASK_HISTORY)
    stickRef.current = true
    if (retryId) patchQa(id, { status: 'running', answer: '', error: undefined })
    else {
      setQa((list) => [...list, { id, question: q, answer: '', status: 'running', ts: Date.now() }])
      setQuestion('')
    }
    try {
      const { input, basis } = await gatherMaterial()
      const material = input.length > ASK_MATERIAL_CHARS ? tt('（前面內容過長已省略）\n…\n') + input.slice(-ASK_MATERIAL_CHARS) : input
      const parts = [`${tt('【工作階段紀錄】')}（${basis}）\n${material}`]
      if (summary.text) parts.push(`${tt('【摘要】')}\n${summary.text}`)
      if (history.length)
        parts.push(
          `${tt('【先前的問答】')}\n` +
            history.map((x) => `${tt('問：')}${x.question}\n${tt('答：')}${x.answer.slice(0, ASK_ANSWER_CHARS)}`).join('\n\n')
        )
      parts.push(`${tt('【問題】')}\n${q}`)
      const job = runAi('ask', parts.join('\n\n'), tab.connId, (acc) => patchQa(id, { answer: acc }))
      askJob.current = job
      const out = await job.promise
      patchQa(id, { status: 'done', answer: out })
    } catch (e) {
      const msg = errText(e)
      patchQa(id, msg.includes(tt('已取消')) ? { status: 'done' } : { status: 'error', error: msg })
    } finally {
      askJob.current = null
    }
  }

  // 新問題送出時捲到底；回答串流時，使用者停在底部附近才跟著捲動
  useEffect(() => {
    const el = listRef.current
    if (!el) return
    if (stickRef.current || el.scrollHeight - el.scrollTop - el.clientHeight < 120) el.scrollTop = el.scrollHeight
    stickRef.current = false
  }, [qa])

  const copy = (t: string): void => {
    void api.clipboard.writeText(t)
    toast(tt('已複製'), 'success')
  }

  const fmtTime = (ts: number): string => new Date(ts).toLocaleTimeString(getLang(), { hour: '2-digit', minute: '2-digit' })

  return (
    <div className="ai-panel">
      <div className="ai-head">
        <Sparkles size={15} className="ai-icon" />
        <span className="ai-title">{tt('AI 助理')}</span>
        <div className="seg">
          <button className={mode === 'translate' ? 'on' : ''} onClick={() => setMode('translate')}>
            <Languages size={13} /> {tt('翻譯')}
          </button>
          <button className={mode === 'summary' ? 'on' : ''} onClick={() => setMode('summary')}>
            <FileText size={13} /> {tt('摘要')}
          </button>
        </div>
        <span className="spacer" />
        <button className="icon-btn" title={tt('關閉')} onClick={() => updateTerm(tab.id, { aiOpen: false })}>
          <X size={14} />
        </button>
      </div>

      <div className="ai-meta">
        <label>
          {tt('來源')}
          <select value={source} onChange={(e) => setSource(e.target.value as Source)}>
            <option value="claude">{tt('Claude Code 工作階段紀錄')}</option>
            <option value="codex">{tt('Codex 工作階段紀錄')}</option>
            <option value="pi">{tt('pi 工作階段紀錄')}</option>
            <option value="screen">{tt('終端機畫面內容')}</option>
          </select>
        </label>
        <div className={`ai-engine ${status.ready ? '' : 'warn'}`} title={tt('在「設定 → AI 翻譯與摘要」變更')}>
          <span>{status.warn ?? status.label}</span>
          <button className="icon-btn" title={tt('AI 設定')} onClick={() => useStore.setState({ settingsOpen: true })}>
            <Gear size={13} />
          </button>
        </div>
        {file && transcriptSource && (
          <div className="ai-file" title={file}>
            {file.replace(/^.*\/(\.[^/]+\/)/, '~/$1')}
          </div>
        )}
      </div>

      {mode === 'translate' ? (
        <>
          <div className="ai-actions">
            <label className={`check ${transcriptSource ? '' : 'disabled'}`} title={transcriptSource ? '' : tt('畫面內容無法自動分辨新回覆，請改用下方按鈕')}>
              <input type="checkbox" checked={auto} disabled={!transcriptSource || !connected} onChange={(e) => setAuto(e.target.checked)} />
              {tt('自動翻譯新的回覆為繁體中文')}
              {auto && <span className="live-dot" />}
            </label>
            <div className="btn-row">
              <button className="btn btn-sm" onClick={() => void translateLatest()} disabled={!connected}>
                {transcriptSource ? tt('翻譯最新回覆') : tt('翻譯畫面')}
              </button>
              <button className="btn btn-sm" onClick={translateSelection}>
                {tt('翻譯選取文字')}
              </button>
              <span className="spacer" />
              <button className="icon-btn" title={tt('清除')} onClick={() => setItems([])} disabled={!items.length}>
                <Trash2 size={13} />
              </button>
            </div>
          </div>
          <div className="ai-list">
            {items.length === 0 && (
              <div className="ai-empty">
                {transcriptSource
                  ? tt('開啟「自動翻譯」後，代理每次回覆都會自動翻成繁體中文顯示在這裡。')
                  : tt('選取終端機文字後按「翻譯選取文字」，或翻譯目前畫面。')}
              </div>
            )}
            {items.map((it) => (
              <div key={it.id} className={`ai-card ${it.status}`}>
                <div className="ai-card-head">
                  <span>{it.kind === 'reply' ? tt('代理回覆') : it.kind === 'selection' ? tt('選取文字') : tt('畫面內容')}</span>
                  <span className="muted">{fmtTime(it.ts)}</span>
                  {it.status === 'skipped' && <span className="chip">{tt('原文已是中文')}</span>}
                  {(it.status === 'queued' || it.status === 'running') && <span className="chip ok">{it.status === 'queued' ? tt('排隊中') : tt('翻譯中…')}</span>}
                  <span className="spacer" />
                  <button className="icon-btn" title={it.showOriginal ? tt('隱藏原文') : tt('顯示原文')} onClick={() => patch(it.id, { showOriginal: !it.showOriginal })}>
                    {it.showOriginal ? <EyeOff size={13} /> : <Eye size={13} />}
                  </button>
                  <button className="icon-btn" title={tt('複製譯文')} disabled={!it.translated} onClick={() => copy(it.translated)}>
                    <Copy size={13} />
                  </button>
                </div>
                {it.showOriginal && <div className="ai-original"><Markdown text={it.original} /></div>}
                {it.status === 'error' ? (
                  <div className="ai-error">
                    {it.error}
                    <button
                      className="link-btn"
                      onClick={() => {
                        patch(it.id, { status: 'queued', error: undefined })
                        queueRef.current.push({ id: it.id, text: it.original })
                        void pump()
                      }}
                    >
                      {tt('重試')}
                    </button>
                  </div>
                ) : it.translated ? (
                  <Markdown text={it.translated} />
                ) : (
                  <div className="ai-wait">…</div>
                )}
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="ai-actions">
            <div className="btn-row">
              {summary.status === 'running' ? (
                <button className="btn btn-sm btn-danger" onClick={() => summaryJob.current?.cancel()}>
                  <Square size={12} /> {tt('停止')}
                </button>
              ) : (
                <button className="btn btn-sm btn-primary" onClick={() => void summarize()} disabled={!connected && source !== 'screen'}>
                  {summary.text ? <RefreshCw size={12} /> : <Sparkles size={12} />} {summary.text ? tt('重新產生摘要') : tt('產生 AI 摘要')}
                </button>
              )}
              <span className="spacer" />
              <button className="icon-btn" title={tt('複製摘要')} disabled={!summary.text} onClick={() => copy(summary.text)}>
                <Copy size={13} />
              </button>
              <button className="icon-btn" title={tt('清除追問')} disabled={!qa.length || asking} onClick={() => setQa([])}>
                <Trash2 size={13} />
              </button>
            </div>
            <div className="muted small">
              {transcriptSource ? tt('依據 {v} 的工作階段紀錄（最近約 40 萬字元），整理目標、進度與待辦。', { v: TRANSCRIPT_AGENTS[source] }) : tt('依據終端機畫面與捲動歷史整理重點。')}
            </div>
          </div>
          <div className="ai-list" ref={listRef}>
            {summary.status === 'idle' && qa.length === 0 && (
              <div className="ai-empty">
                {tt('按「產生 AI 摘要」，快速掌握代理做了什麼、目前卡在哪裡、接下來要做什麼。')}
                <br />
                {tt('也可以直接在下方輸入問題，詢問這個工作階段的細節。')}
              </div>
            )}
            {summary.status === 'error' && <div className="ai-error">{summary.error}</div>}
            {(summary.text || summary.status === 'running') && (
              <div className="ai-card summary">
                {summary.basis && <div className="ai-card-head muted">{tt('依據：{basis}', { basis: summary.basis })}</div>}
                {summary.text ? <Markdown text={summary.text} /> : <div className="ai-wait">{tt('整理中…')}</div>}
              </div>
            )}
            {qa.map((x) => (
              <div key={x.id} className="ai-qa">
                <div className="ai-q">{x.question}</div>
                <div className={`ai-card ai-a ${x.status}`}>
                  <div className="ai-card-head">
                    <span>{tt('AI 回答')}</span>
                    <span className="muted">{fmtTime(x.ts)}</span>
                    {x.status === 'running' && <span className="chip ok">{tt('回答中…')}</span>}
                    <span className="spacer" />
                    <button className="icon-btn" title={tt('複製回答')} disabled={!x.answer} onClick={() => copy(x.answer)}>
                      <Copy size={13} />
                    </button>
                  </div>
                  {x.status === 'error' ? (
                    <div className="ai-error">
                      {x.error}
                      <button className="link-btn" disabled={asking} onClick={() => void askQuestion(x.question, x.id)}>
                        {tt('重試')}
                      </button>
                    </div>
                  ) : x.answer ? (
                    <Markdown text={x.answer} />
                  ) : (
                    <div className="ai-wait">{x.status === 'running' ? tt('思考中…') : tt('（已停止）')}</div>
                  )}
                </div>
              </div>
            ))}
          </div>
          <div className="ai-ask">
            <div className="ai-ask-row">
              <textarea
                rows={2}
                value={question}
                placeholder={tt('追問這個工作階段，例如：測試為什麼失敗？')}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => {
                  // 中文輸入法選字時的 Enter 不送出
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    if (!asking && askable) void askQuestion(question)
                  }
                }}
              />
              {asking ? (
                <button className="btn btn-sm btn-danger" onClick={() => askJob.current?.cancel()}>
                  <Square size={12} /> {tt('停止')}
                </button>
              ) : (
                <button className="btn btn-sm btn-primary" disabled={!question.trim() || !askable} onClick={() => void askQuestion(question)}>
                  <Send size={12} /> {tt('送出')}
                </button>
              )}
            </div>
            <div className="hint">{tt('Enter 送出・Shift+Enter 換行')}</div>
          </div>
        </>
      )}
    </div>
  )
}
