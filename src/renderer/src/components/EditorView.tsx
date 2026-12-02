import { useEffect, useRef, useState } from 'react'
import { Bot, FileCode2, HardDrive, RotateCw, Save, ShieldAlert } from 'lucide-react'
import { LANGUAGES, languageFor, monaco } from '../monaco'
import {
  appendToComposer,
  connLabel,
  reloadEditor,
  saveEditor,
  toast,
  updateEditor,
  useStore,
  type EditorTab
} from '../store'

const ENCODINGS = [
  ['utf8', 'UTF-8'],
  ['utf8bom', 'UTF-8 with BOM'],
  ['big5', 'Big5（繁中）'],
  ['gbk', 'GBK（簡中）'],
  ['shift_jis', 'Shift-JIS'],
  ['utf16le', 'UTF-16 LE'],
  ['latin1', 'Latin-1']
]

export function EditorView({ tab, active }: { tab: EditorTab; active: boolean }): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const edRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const savedVersion = useRef(0)
  const tabRef = useRef(tab)
  tabRef.current = tab
  const settings = useStore((s) => s.settings)
  const conn = useStore((s) => (tab.source.type === 'remote' ? s.conns[tab.source.connId] : undefined))
  const [language, setLanguage] = useState(() => languageFor(tab.title))
  const [cursor, setCursor] = useState('1:1')

  const doSave = async (): Promise<void> => {
    const ed = edRef.current
    if (!ed) return
    const model = ed.getModel()!
    const version = model.getAlternativeVersionId()
    const ok = await saveEditor(tabRef.current.id, model.getValue())
    if (ok) {
      savedVersion.current = version
      updateEditor(tabRef.current.id, { dirty: model.getAlternativeVersionId() !== version })
    }
  }

  const sendSelection = (): void => {
    const ed = edRef.current
    if (!ed) return
    const sel = ed.getSelection()
    const model = ed.getModel()
    if (!sel || !model) return
    const text = sel.isEmpty() ? model.getValue() : model.getValueInRange(sel)
    const t = tabRef.current
    const path = t.source.path
    const range = sel.isEmpty() ? '' : `:${sel.startLineNumber}-${sel.endLineNumber}`
    const block = `\n${path}${range}\n\`\`\`${language === 'plaintext' ? '' : language}\n${text}\n\`\`\`\n`
    appendToComposer(t.source.type === 'remote' ? t.source.connId : null, block)
  }

  useEffect(() => {
    const model = monaco.editor.createModel(tab.initialContent, language)
    const ed = monaco.editor.create(hostRef.current!, {
      model,
      theme: settings.theme === 'light' ? 'yt-light' : 'yt-dark',
      fontSize: settings.editorFontSize,
      wordWrap: settings.editorWordWrap ? 'on' : 'off',
      minimap: { enabled: settings.editorMinimap },
      automaticLayout: true,
      fontFamily: "'Cascadia Code', 'JetBrains Mono', Consolas, Menlo, 'Noto Sans Mono CJK TC', monospace",
      renderWhitespace: 'selection',
      scrollBeyondLastLine: false,
      unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: true },
      smoothScrolling: true,
      tabSize: 4,
      detectIndentation: true
    })
    edRef.current = ed
    savedVersion.current = model.getAlternativeVersionId()
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void doSave())
    ed.addAction({
      id: 'yt.sendToAgent',
      label: '傳送選取內容到 AI 輸入框',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyA],
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 0,
      run: () => sendSelection()
    })
    const sub = model.onDidChangeContent(() => {
      const dirty = model.getAlternativeVersionId() !== savedVersion.current
      if (dirty !== tabRef.current.dirty) updateEditor(tabRef.current.id, { dirty })
    })
    const cur = ed.onDidChangeCursorPosition((e) => setCursor(`${e.position.lineNumber}:${e.position.column}`))
    return () => {
      sub.dispose()
      cur.dispose()
      ed.dispose()
      model.dispose()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.id])

  // 重新載入
  useEffect(() => {
    const ed = edRef.current
    if (!ed || tab.loadVersion === 0) return
    const model = ed.getModel()!
    model.setValue(tab.initialContent)
    savedVersion.current = model.getAlternativeVersionId()
    updateEditor(tab.id, { dirty: false })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.loadVersion])

  useEffect(() => {
    edRef.current?.updateOptions({
      theme: settings.theme === 'light' ? 'yt-light' : 'yt-dark',
      fontSize: settings.editorFontSize,
      wordWrap: settings.editorWordWrap ? 'on' : 'off',
      minimap: { enabled: settings.editorMinimap }
    })
    monaco.editor.setTheme(settings.theme === 'light' ? 'yt-light' : 'yt-dark')
  }, [settings])

  useEffect(() => {
    const m = edRef.current?.getModel()
    if (m) monaco.editor.setModelLanguage(m, language)
  }, [language])

  useEffect(() => {
    if (active) requestAnimationFrame(() => {
      edRef.current?.layout()
      edRef.current?.focus()
    })
  }, [active])

  const remote = tab.source.type === 'remote'
  const sudo = tab.source.type === 'remote' && tab.source.sudo

  return (
    <div className="editor-view" style={{ display: active ? 'flex' : 'none' }}>
      <div className="editor-toolbar">
        {remote ? <FileCode2 size={14} /> : <HardDrive size={14} />}
        <span className="path" title={tab.source.path}>
          {remote ? `${connLabel(conn)}:` : '本機：'}
          {tab.source.path}
        </span>
        {sudo && (
          <span className="badge badge-root">
            <ShieldAlert size={12} /> sudo
          </span>
        )}
        <span className="spacer" />
        <button className="btn btn-sm" title="傳送選取內容到 AI 輸入框（Ctrl+Shift+A）" onClick={sendSelection}>
          <Bot size={13} /> 傳給 AI
        </button>
        <button className="btn btn-sm" onClick={() => reloadEditor(tab.id)} title="從來源重新載入">
          <RotateCw size={13} /> 重新載入
        </button>
        <button className="btn btn-sm btn-primary" onClick={() => void doSave()} disabled={!tab.dirty} title="儲存（Ctrl+S）">
          <Save size={13} /> 儲存
        </button>
      </div>
      <div className="editor-host" ref={hostRef} />
      <div className="editor-status">
        <span>行:欄 {cursor}</span>
        <select value={language} onChange={(e) => setLanguage(e.target.value)} title="語法">
          {LANGUAGES().map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        <select
          value={tab.encoding}
          title="存檔編碼"
          onChange={(e) => {
            updateEditor(tab.id, { encoding: e.target.value, dirty: true })
            toast(`儲存時將以 ${e.target.value.toUpperCase()} 編碼寫入`, 'info')
          }}
        >
          {ENCODINGS.map(([v, n]) => (
            <option key={v} value={v}>
              {n}
            </option>
          ))}
          {!ENCODINGS.some(([v]) => v === tab.encoding) && <option value={tab.encoding}>{tab.encoding}</option>}
        </select>
      </div>
    </div>
  )
}
