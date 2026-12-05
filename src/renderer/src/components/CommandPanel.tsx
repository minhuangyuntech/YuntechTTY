import { useEffect, useMemo, useRef, useState } from 'react'
import {
  BookOpenText,
  Copy,
  CornerDownLeft,
  FileCode,
  Lightbulb,
  ListChecks,
  Play,
  ScrollText,
  Search,
  ShieldAlert,
  Sparkles,
  Square,
  TriangleAlert
} from 'lucide-react'
import { cheatsFor, SUGGEST_EXAMPLES } from '@shared/cheatsheet'
import { assessRisk, maxRisk, parseSuggestions, type CmdLang, type CmdRisk, type CmdSuggestResult, type CmdSuggestion } from '@shared/cmd'
import { posix } from '@shared/shell'
import type { AiTask, CommandDoc } from '@shared/types'
import { runAi, type AiJob } from '../aiClient'
import { api, dialogs, isMac, openRemoteFile, toast, toastError, useStore, type TerminalTab } from '../store'
import { getXterm, pasteToTerminal, terminalText } from '../termRegistry'
import { useAiStatus } from './AiPanel'
import { Markdown } from './Markdown'
import { t as tt, tk } from '@shared/i18n'

type View = 'suggest' | 'explain' | 'doc' | 'cheat'

/** 切換面板時保留內容 */
const memory: {
  lang: CmdLang
  view: View
  ask: string
  result: CmdSuggestResult | null
  raw: string
  explainInput: string
  explainOut: string
  docQuery: string
  doc: CommandDoc | null
  docSummary: string
  cheatQuery: string
} = {
  lang: 'linux',
  view: 'suggest',
  ask: '',
  result: null,
  raw: '',
  explainInput: '',
  explainOut: '',
  docQuery: '',
  doc: null,
  docSummary: '',
  cheatQuery: ''
}
try {
  const l = localStorage.getItem('yt.cmdLang')
  if (l === 'python' || l === 'linux') memory.lang = l
} catch {
  /* ignore */
}

/** 指令要送去的終端機：目前分頁；否則目前連線最近開啟的終端機 */
function useTarget(): { tab?: TerminalTab; connId?: string } {
  const tabs = useStore((s) => s.tabs)
  const activeId = useStore((s) => s.activeTabId)
  const focus = useStore((s) => s.focusConnId)
  const conns = useStore((s) => s.conns)
  const active = tabs.find((t) => t.id === activeId)
  let tab: TerminalTab | undefined = active?.kind === 'terminal' ? active : undefined
  if (!tab) tab = tabs.filter((t): t is TerminalTab => t.kind === 'terminal' && (!focus || t.connId === focus)).pop()
  const connId = tab?.connId ?? (focus && conns[focus]?.status === 'connected' ? focus : undefined)
  return { tab, connId }
}

const RISK_LABEL: Record<CmdRisk, string> = { safe: tk('安全'), caution: tk('需注意'), danger: tk('危險') }

async function confirmRun(command: string, aiRisk: CmdRisk = 'safe'): Promise<boolean> {
  const { risk: ruleRisk, reasons } = assessRisk(command)
  const risk = maxRisk(aiRisk, ruleRisk)
  if (risk === 'safe') return true
  return dialogs.confirm({
    title: risk === 'danger' ? tt('⚠ 危險指令') : tt('執行前請確認'),
    message: tt('{command}\n\n{v}\n\n確定要在終端機執行嗎？', { command, v: reasons.length ? reasons.map((r) => '・' + r).join('\n') : tt('此指令可能變更資料或系統設定。') }),
    danger: true,
    okLabel: tt('仍要執行')
  })
}

export function CommandPanel(): React.JSX.Element {
  const [lang, setLangState] = useState<CmdLang>(memory.lang)
  const [view, setViewState] = useState<View>(memory.view)
  const { tab, connId } = useTarget()
  const status = useAiStatus()

  const setLang = (l: CmdLang): void => {
    memory.lang = l
    setLangState(l)
    try {
      localStorage.setItem('yt.cmdLang', l)
    } catch {
      /* ignore */
    }
  }
  const setView = (v: View): void => {
    memory.view = v
    setViewState(v)
  }

  const insert = (text: string, run = false): void => {
    if (!tab) return toast(tt('請先開啟一個終端機分頁'), 'warn')
    if (tab.status !== 'open') return toast(tt('目標終端機尚未連線'), 'warn')
    pasteToTerminal(tab.id, text, run)
  }

  const runChecked = async (command: string, risk: CmdRisk = 'safe'): Promise<void> => {
    if (await confirmRun(command, risk)) insert(command, true)
  }

  const copy = (t: string): void => {
    void api.clipboard.writeText(t)
    toast(tt('已複製'), 'success')
  }

  const codeActions = (code: string): React.ReactNode => (
    <>
      <button className="icon-btn" title={tt('插入終端機（不執行）')} onClick={() => insert(code)}>
        <CornerDownLeft size={13} />
      </button>
      <button className="icon-btn" title={tt('複製')} onClick={() => copy(code)}>
        <Copy size={13} />
      </button>
    </>
  )

  return (
    <div className="panel cmd-panel">
      <div className="panel-header">
        <span className="panel-title">{tt('指令助手')}</span>
        <span className="spacer" />
        <div className="seg">
          <button className={lang === 'linux' ? 'on' : ''} onClick={() => setLang('linux')}>
            Linux
          </button>
          <button className={lang === 'python' ? 'on' : ''} onClick={() => setLang('python')}>
            Python
          </button>
        </div>
      </div>
      <div className="cmd-tabs">
        <button className={view === 'suggest' ? 'on' : ''} onClick={() => setView('suggest')} title={tt('用中文描述需求，AI 產生指令')}>
          <Lightbulb size={13} /> {tt('建議')}
        </button>
        <button className={view === 'explain' ? 'on' : ''} onClick={() => setView('explain')} title={tt('解釋指令或分析錯誤')}>
          <Sparkles size={13} /> {tt('解釋')}
        </button>
        <button className={view === 'doc' ? 'on' : ''} onClick={() => setView('doc')} title={tt('查詢遠端主機上的 man／--help／pydoc')}>
          <BookOpenText size={13} /> {tt('文件')}
        </button>
        <button className={view === 'cheat' ? 'on' : ''} onClick={() => setView('cheat')} title={tt('常用指令速查（離線可用）')}>
          <ListChecks size={13} /> {tt('速查')}
        </button>
      </div>
      <div className="cmd-target">
        {tab ? (
          <>
            {tt('目標終端機：')}<b>{tab.title}</b>
            {tab.status !== 'open' && <span className="muted">{tt('（未連線）')}</span>}
          </>
        ) : (
          <span className="muted">{tt('尚未開啟終端機：可查詢，但無法插入指令')}</span>
        )}
      </div>
      {view !== 'cheat' && view !== 'doc' && !status.ready && (
        <div className="warn-box cmd-warn">
          {tt('{warn}：請到「設定 → AI 翻譯與摘要」填寫。「文件」與「速查」不需要 AI 也能使用。', { warn: status.warn })}
        </div>
      )}
      <div className="panel-scroll cmd-body">
        {view === 'suggest' && <SuggestView lang={lang} connId={connId} tab={tab} insert={insert} runChecked={runChecked} copy={copy} />}
        {view === 'explain' && <ExplainView connId={connId} tab={tab} codeActions={codeActions} />}
        {view === 'doc' && <DocView lang={lang} connId={connId} codeActions={codeActions} copy={copy} />}
        {view === 'cheat' && <CheatView lang={lang} insert={insert} copy={copy} />}
      </div>
    </div>
  )
}

function useAiJob(): {
  running: boolean
  start(task: AiTask, text: string, connId: string | undefined, onDelta?: (acc: string) => void): Promise<string | null>
  stop(): void
} {
  const ref = useRef<AiJob | null>(null)
  const [running, setRunning] = useState(false)
  useEffect(() => () => ref.current?.cancel(), [])
  return {
    running,
    start: async (task, text, connId, onDelta) => {
      ref.current?.cancel()
      setRunning(true)
      const job = runAi(task, text, connId, onDelta ?? (() => undefined))
      ref.current = job
      try {
        return await job.promise
      } catch (e) {
        if (!String(e).includes('CANCELED')) toastError(e, tt('AI 請求失敗'))
        return null
      } finally {
        if (ref.current === job) ref.current = null
        setRunning(false)
      }
    },
    stop: () => ref.current?.cancel()
  }
}

// ---------------- 建議 ----------------

function SuggestView({
  lang,
  connId,
  tab,
  insert,
  runChecked,
  copy
}: {
  lang: CmdLang
  connId?: string
  tab?: TerminalTab
  insert(t: string, run?: boolean): void
  runChecked(c: string, r?: CmdRisk): Promise<void>
  copy(t: string): void
}): React.JSX.Element {
  const [ask, setAsk] = useState(memory.ask)
  const [result, setResult] = useState<CmdSuggestResult | null>(memory.result)
  const [raw, setRaw] = useState(memory.raw)
  const [progress, setProgress] = useState(0)
  const job = useAiJob()
  const filesCwd = useStore((s) => (connId ? s.filesCwd[connId] : undefined))

  useEffect(() => {
    memory.ask = ask
  }, [ask])

  const generate = async (): Promise<void> => {
    const q = ask.trim()
    if (!q) return
    setResult(null)
    setRaw('')
    setProgress(0)
    let ctx = tt('（未連線，環境未知）')
    if (connId) ctx = await api.cmd.context(connId).catch(() => ctx)
    const cwd = tab?.cwd || filesCwd
    const prompt = [
      tt('【遠端環境】'),
      ctx,
      cwd ? tt('目前工作目錄（參考）：{cwd}', { cwd }) : '',
      '',
      tt('【語言模式】{v}', { v: lang === 'python' ? tt('Python 3（優先提供 Python 程式碼，或 python3／pip 相關指令）') : 'Linux shell（bash）' }),
      '',
      tt('【需求】'),
      q
    ]
      .filter((x) => x !== '')
      .join('\n')
    const out = await job.start('suggest', prompt, connId, (acc) => setProgress(acc.length))
    if (out === null) return
    const parsed = parseSuggestions(out)
    memory.result = parsed
    memory.raw = parsed ? '' : out
    setResult(parsed)
    setRaw(parsed ? '' : out)
  }

  const runPython = async (code: string): Promise<void> => {
    insert(`python3 - <<'YT_PY'\n${code.replace(/\s+$/, '')}\nYT_PY`, true)
  }

  const savePython = async (code: string): Promise<void> => {
    if (!connId) return toast(tt('請先連線'), 'warn')
    const conn = useStore.getState().conns[connId]
    const dir = tab?.cwd || filesCwd || conn?.homeDir || '~'
    const p = await dialogs.input({ title: tt('存成 Python 檔'), label: tt('遠端檔案路徑'), value: posix.join(dir, 'snippet.py') })
    if (!p) return
    try {
      const exists = await api.fs.stat(connId, p).then(
        () => true,
        () => false
      )
      if (exists && !(await dialogs.confirm({ title: tt('檔案已存在'), message: tt('{p} 已存在，要覆寫嗎？', { p }), danger: true, okLabel: tt('覆寫') }))) return
      await api.fs.write(connId, p, code.replace(/\s*$/, '\n'), 'utf8')
      toast(tt('已存成 {p}', { p }), 'success')
      void openRemoteFile(connId, p)
    } catch (e) {
      toastError(e, tt('儲存失敗'))
    }
  }

  return (
    <div className="cmd-section">
      <textarea
        className="cmd-ask"
        rows={3}
        value={ask}
        placeholder={lang === 'python' ? tt('想用 Python 做什麼？例：讀取 data.csv 並畫出折線圖') : tt('想做什麼？例：找出 /var/log 中超過 100MB 的檔案')}
        onChange={(e) => setAsk(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter' && (isMac ? e.metaKey : e.ctrlKey)) {
            e.preventDefault()
            void generate()
          }
        }}
      />
      <div className="btn-row">
        {job.running ? (
          <button className="btn btn-sm btn-danger" onClick={job.stop}>
            <Square size={12} /> {tt('停止')}
          </button>
        ) : (
          <button className="btn btn-sm btn-primary" onClick={() => void generate()} disabled={!ask.trim()}>
            <Lightbulb size={13} /> {tt('產生指令')}
          </button>
        )}
        <span className="muted small">{job.running ? tt('產生中…{v}', { v: progress ? tt('（{progress} 字）', { progress }) : '' }) : `${isMac ? '⌘' : 'Ctrl'}+Enter`}</span>
      </div>
      {!result && !raw && !job.running && (
        <div className="chips">
          {SUGGEST_EXAMPLES[lang].map((ex) => (
            <button key={ex} className="chip-btn" onClick={() => setAsk(tt(ex))}>
              {tt(ex)}
            </button>
          ))}
        </div>
      )}
      {result?.commands.map((c, i) => (
        <SuggestionCard key={i} s={c} insert={insert} runChecked={runChecked} copy={copy} runPython={runPython} savePython={savePython} />
      ))}
      {result?.notes && (
        <div className="hint-box">
          <Markdown text={result.notes} />
        </div>
      )}
      {raw && (
        <div className="cmd-card">
          <Markdown text={raw} />
        </div>
      )}
    </div>
  )
}

function SuggestionCard({
  s,
  insert,
  runChecked,
  copy,
  runPython,
  savePython
}: {
  s: CmdSuggestion
  insert(t: string, run?: boolean): void
  runChecked(c: string, r?: CmdRisk): Promise<void>
  copy(t: string): void
  runPython(code: string): Promise<void>
  savePython(code: string): Promise<void>
}): React.JSX.Element {
  const [code, setCode] = useState(s.command)
  const rule = s.kind === 'shell' ? assessRisk(code) : { risk: 'safe' as CmdRisk, reasons: [] }
  const risk = maxRisk(s.risk, rule.risk)
  // 側邊面板較窄：依折行後的估計行數決定高度，讓整個指令都看得到
  const lines = code.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 34)), 0)
  return (
    <div className={`cmd-card risk-${risk}`}>
      <div className="cmd-card-head">
        <span className="cmd-title">{s.title || (s.kind === 'python' ? tt('Python 程式') : tt('指令'))}</span>
        <span className={`risk-badge ${risk}`}>
          {risk !== 'safe' && <TriangleAlert size={11} />} {tt(RISK_LABEL[risk])}
        </span>
        {s.sudo && (
          <span className="risk-badge caution">
            <ShieldAlert size={11} /> sudo
          </span>
        )}
      </div>
      <textarea
        className="cmd-code"
        value={code}
        spellCheck={false}
        rows={Math.min(16, Math.max(1, lines))}
        onChange={(e) => setCode(e.target.value)}
        title={tt('可直接修改後再插入或執行')}
      />
      <div className="btn-row cmd-actions">
        {s.kind === 'shell' ? (
          <>
            <button className="btn btn-sm" onClick={() => insert(code)} title={tt('貼到終端機，不按 Enter，可再修改')}>
              <CornerDownLeft size={12} /> {tt('插入')}
            </button>
            <button className={`btn btn-sm ${risk === 'safe' ? 'btn-primary' : ''}`} onClick={() => void runChecked(code, s.risk)}>
              <Play size={12} /> {tt('執行')}
            </button>
          </>
        ) : (
          <>
            <button className="btn btn-sm btn-primary" onClick={() => void runPython(code)} title={tt('以 python3 - <<EOF 的方式在終端機執行')}>
              <Play size={12} /> {tt('以 python3 執行')}
            </button>
            <button className="btn btn-sm" onClick={() => void savePython(code)}>
              <FileCode size={12} /> {tt('存成 .py')}
            </button>
          </>
        )}
        <button className="icon-btn" title={tt('複製')} onClick={() => copy(code)}>
          <Copy size={13} />
        </button>
      </div>
      {rule.reasons.length > 0 && <div className="risk-reasons">{rule.reasons.map((r) => '・' + r).join('\n')}</div>}
      {s.explanation && (
        <details className="cmd-explain" open>
          <summary>{tt('說明')}</summary>
          <Markdown text={s.explanation} />
        </details>
      )}
    </div>
  )
}

// ---------------- 解釋 ----------------

function ExplainView({ connId, tab, codeActions }: { connId?: string; tab?: TerminalTab; codeActions(code: string): React.ReactNode }): React.JSX.Element {
  const [input, setInput] = useState(memory.explainInput)
  const [out, setOut] = useState(memory.explainOut)
  const job = useAiJob()

  useEffect(() => {
    memory.explainInput = input
  }, [input])

  const run = async (task: 'explain' | 'error', text: string): Promise<void> => {
    if (!text.trim()) return
    setOut('')
    const r = await job.start(task, text, connId, (acc) => setOut(acc))
    if (r !== null) {
      setOut(r)
      memory.explainOut = r
    }
  }

  const fromSelection = (): void => {
    const sel = tab ? (getXterm(tab.id)?.getSelection() ?? '') : ''
    if (!sel.trim()) return toast(tt('請先在終端機中選取文字'), 'info')
    setInput(sel.trim())
  }

  const analyzeError = async (): Promise<void> => {
    if (!tab) return toast(tt('請先開啟終端機分頁'), 'warn')
    let text = ''
    if (tab.tmuxSession && connId) text = await api.ai.tmuxCapture(connId, tab.tmuxSession, 120).catch(() => '')
    if (!text) text = terminalText(tab.id, 120)
    if (!text) return toast(tt('終端機目前沒有內容'), 'info')
    await run('error', text)
  }

  return (
    <div className="cmd-section">
      <textarea
        className="cmd-ask mono"
        rows={4}
        value={input}
        placeholder={tt('貼上要解釋的指令或程式碼，例如：\nfind . -name "*.log" -mtime +7 -exec gzip {} \\;')}
        onChange={(e) => setInput(e.target.value)}
        spellCheck={false}
      />
      <div className="btn-row">
        {job.running ? (
          <button className="btn btn-sm btn-danger" onClick={job.stop}>
            <Square size={12} /> {tt('停止')}
          </button>
        ) : (
          <button className="btn btn-sm btn-primary" onClick={() => void run('explain', input)} disabled={!input.trim()}>
            <Sparkles size={13} /> {tt('解釋')}
          </button>
        )}
        <button className="btn btn-sm" onClick={fromSelection} title={tt('帶入終端機中選取的文字')}>
          {tt('帶入選取文字')}
        </button>
      </div>
      <button className="btn btn-sm cmd-error-btn" onClick={() => void analyzeError()} disabled={job.running}>
        <ScrollText size={13} /> {tt('分析終端機最近的錯誤')}
      </button>
      {out && (
        <div className="cmd-card">
          <Markdown text={out} codeActions={codeActions} />
        </div>
      )}
    </div>
  )
}

// ---------------- 文件 ----------------

const DOC_SOURCE: Record<CommandDoc['source'], string> = {
  man: 'man page',
  help: tk('--help 輸出'),
  builtin: tk('shell 內建指令說明'),
  pydoc: 'pydoc'
}

function DocView({
  lang,
  connId,
  codeActions,
  copy
}: {
  lang: CmdLang
  connId?: string
  codeActions(code: string): React.ReactNode
  copy(t: string): void
}): React.JSX.Element {
  const [q, setQ] = useState(memory.docQuery)
  const [doc, setDoc] = useState<CommandDoc | null>(memory.doc)
  const [summary, setSummary] = useState(memory.docSummary)
  const [loading, setLoading] = useState(false)
  const job = useAiJob()

  useEffect(() => {
    memory.docQuery = q
  }, [q])

  const lookup = async (): Promise<void> => {
    if (!connId) return toast(tt('請先連線到遠端主機'), 'warn')
    if (!q.trim()) return
    setLoading(true)
    setSummary('')
    memory.docSummary = ''
    try {
      const d = await api.cmd.help(connId, q.trim(), lang)
      setDoc(d)
      memory.doc = d
    } catch (e) {
      setDoc(null)
      memory.doc = null
      toastError(e, tt('查詢失敗'))
    } finally {
      setLoading(false)
    }
  }

  const summarize = async (): Promise<void> => {
    if (!doc) return
    setSummary('')
    const r = await job.start('doc', tt('查詢：{query}\n來源：{v}\n\n{text}', { query: doc.query, v: tt(DOC_SOURCE[doc.source]), text: doc.text }), connId, (acc) => setSummary(acc))
    if (r !== null) {
      setSummary(r)
      memory.docSummary = r
    }
  }

  return (
    <div className="cmd-section">
      <div className="input-btn">
        <input
          value={q}
          placeholder={lang === 'python' ? tt('模組或函式，例如 json、os.path、subprocess.run') : tt('指令名稱，例如 tar、find、systemctl、git log')}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void lookup()}
          spellCheck={false}
        />
        <button className="btn btn-sm btn-primary" onClick={() => void lookup()} disabled={loading || !q.trim()}>
          <Search size={13} /> {tt('查詢')}
        </button>
      </div>
      <div className="muted small">{tt('文件直接取自遠端主機（{v}），內容與該主機安裝的版本一致。', { v: lang === 'python' ? 'pydoc' : tt('man、--help 或 shell 內建說明') })}</div>
      {doc && (
        <>
          <div className="btn-row">
            <span className="chip ok">
              {doc.query}・{tt(DOC_SOURCE[doc.source])}
            </span>
            <span className="spacer" />
            {job.running ? (
              <button className="btn btn-sm btn-danger" onClick={job.stop}>
                <Square size={12} /> {tt('停止')}
              </button>
            ) : (
              <button className="btn btn-sm btn-primary" onClick={() => void summarize()}>
                <Sparkles size={13} /> {tt('AI 中文重點整理')}
              </button>
            )}
            <button className="icon-btn" title={tt('複製文件')} onClick={() => copy(doc.text)}>
              <Copy size={13} />
            </button>
          </div>
          {summary && (
            <div className="cmd-card">
              <Markdown text={summary} codeActions={codeActions} />
            </div>
          )}
          <pre className="doc-text">{doc.text}</pre>
        </>
      )}
    </div>
  )
}

// ---------------- 速查 ----------------

function CheatView({ lang, insert, copy }: { lang: CmdLang; insert(t: string): void; copy(t: string): void }): React.JSX.Element {
  const [q, setQ] = useState(memory.cheatQuery)
  const [cat, setCat] = useState<string | null>(null)
  // 速查表的分類、說明與 <…> 佔位字依介面語言顯示；中文關鍵字仍可搜尋
  const all = cheatsFor(lang).map((e) => ({ ...e, cat: tt(e.cat), cmd: tt(e.cmd), desc: tt(e.desc), tags: [e.tags && tt(e.tags), e.tags, e.desc].filter(Boolean).join(' ') }))
  const cats = useMemo(() => Array.from(new Set(all.map((e) => e.cat))), [all])
  useEffect(() => {
    memory.cheatQuery = q
  }, [q])
  useEffect(() => setCat(null), [lang])
  const k = q.trim().toLowerCase()
  const list = all.filter(
    (e) => (!cat || e.cat === cat) && (!k || e.cmd.toLowerCase().includes(k) || e.desc.toLowerCase().includes(k) || (e.tags ?? '').toLowerCase().includes(k))
  )
  return (
    <div className="cmd-section">
      <input value={q} placeholder={tt('搜尋，例如：壓縮、port、venv、log')} onChange={(e) => setQ(e.target.value)} spellCheck={false} />
      <div className="chips">
        <button className={`chip-btn ${cat === null ? 'on' : ''}`} onClick={() => setCat(null)}>
          {tt('全部')}
        </button>
        {cats.map((c) => (
          <button key={c} className={`chip-btn ${cat === c ? 'on' : ''}`} onClick={() => setCat(cat === c ? null : c)}>
            {c}
          </button>
        ))}
      </div>
      {list.length === 0 && <div className="muted small">{tt('找不到符合的項目，可以改用「建議」用中文描述需求。')}</div>}
      {list.map((e) => (
        <div key={e.cmd} className="cheat-row" onDoubleClick={() => insert(e.cmd)} title={tt('雙擊插入終端機')}>
          <div className="cheat-cmd">{e.cmd}</div>
          <div className="cheat-desc">{e.desc}</div>
          <div className="cheat-actions">
            <button className="icon-btn" title={tt('插入終端機（不執行，可先替換 <…>）')} onClick={() => insert(e.cmd)}>
              <CornerDownLeft size={13} />
            </button>
            <button className="icon-btn" title={tt('複製')} onClick={() => copy(e.cmd)}>
              <Copy size={13} />
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}
