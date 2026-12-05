import { useRef, useState } from 'react'
import { ImagePlus, SendHorizontal } from 'lucide-react'
import type { AgentDef } from '@shared/types'
import { api, isMac, setDraft, toast, toastError, useStore, type TerminalTab } from '../store'
import { t, tk } from '@shared/i18n'

const KEYS: { label: string; seq: string; title: string }[] = [
  { label: 'Esc', seq: '\x1b', title: tk('中斷／取消（Claude Code、Codex 的中止鍵）') },
  { label: 'Ctrl+C', seq: '\x03', title: tk('送出 Ctrl+C') },
  { label: 'Shift+Tab', seq: '\x1b[Z', title: tk('切換模式（Claude Code 的 plan / auto-accept）') },
  { label: 'Tab', seq: '\t', title: 'Tab' },
  { label: '↑', seq: '\x1b[A', title: tk('上') },
  { label: '↓', seq: '\x1b[B', title: tk('下') },
  { label: 'Enter', seq: '\r', title: tk('送出 Enter') },
  { label: 'y', seq: 'y', title: tk('輸入 y') },
  { label: 'n', seq: 'n', title: tk('輸入 n') }
]

const SLASH: Record<string, string[]> = {
  claude: ['/clear', '/compact', '/model', '/resume', '/init', '/help'],
  codex: ['/new', '/model', '/approvals', '/compact', '/diff', '/status'],
  pi: ['/model', '/login']
}

/** AI 輸入框：用一般文字框打好（含中文輸入法、多行）再一次送進終端機 */
export function Composer({
  tab,
  agent,
  send,
  sendRaw,
  focusTerminal
}: {
  tab: TerminalTab
  agent?: AgentDef
  send(text: string): boolean
  sendRaw(seq: string): void
  focusTerminal(): void
}): React.JSX.Element {
  const draft = useStore((s) => s.drafts[tab.id] ?? '')
  const ref = useRef<HTMLTextAreaElement>(null)
  const [history, setHistory] = useState<string[]>([])
  const [hIdx, setHIdx] = useState(-1)
  const [uploading, setUploading] = useState(false)

  const submit = (): void => {
    const text = draft.replace(/\s+$/, '')
    if (send(text)) {
      if (text) setHistory((h) => [text, ...h.filter((x) => x !== text)].slice(0, 50))
      setHIdx(-1)
      setDraft(tab.id, '')
    }
  }

  const insert = (s: string): void => {
    const el = ref.current
    if (!el) return setDraft(tab.id, draft + s)
    const start = el.selectionStart ?? draft.length
    const end = el.selectionEnd ?? draft.length
    const next = draft.slice(0, start) + s + draft.slice(end)
    setDraft(tab.id, next)
    requestAnimationFrame(() => {
      el.focus()
      el.selectionStart = el.selectionEnd = start + s.length
    })
  }

  const uploadImage = async (blob: Blob, type: string): Promise<void> => {
    setUploading(true)
    try {
      const ext = (type.split('/')[1] || 'png').replace('jpeg', 'jpg')
      const p = await api.agents.uploadImage(tab.connId, new Uint8Array(await blob.arrayBuffer()), ext)
      insert(p + ' ')
      toast(t('圖片已上傳到遠端，路徑已插入'), 'success')
    } catch (e) {
      toastError(e, t('上傳圖片失敗'))
    } finally {
      setUploading(false)
    }
  }

  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    for (const item of Array.from(e.clipboardData.items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile()
        if (f) {
          e.preventDefault()
          void uploadImage(f, item.type)
          return
        }
      }
    }
  }

  const onDrop = (e: React.DragEvent<HTMLTextAreaElement>): void => {
    const files = Array.from(e.dataTransfer.files)
    if (!files.length) return
    e.preventDefault()
    for (const f of files) {
      if (f.type.startsWith('image/')) void uploadImage(f, f.type)
      else toast(t('只能拖放圖片到輸入框；其他檔案請拖到「檔案」面板上傳'), 'info')
    }
  }

  const slash = agent ? SLASH[agent.id] : undefined
  const sendKey = isMac ? '⌘+Enter' : 'Ctrl+Enter'

  return (
    <div className="composer">
      <div className="composer-keys">
        {KEYS.map((k) => (
          <button key={k.label} className="key-btn" title={t(k.title)} onClick={() => sendRaw(k.seq)}>
            {k.label}
          </button>
        ))}
        {slash && <span className="sep" />}
        {slash?.map((c) => (
          <button key={c} className="key-btn slash" title={t('插入 {c}', { c })} onClick={() => insert(c + ' ')}>
            {c}
          </button>
        ))}
        <span className="spacer" />
        <span className="hint">
          {t('{sendKey} 送出・Enter 換行・可貼上／拖放圖片', { sendKey })}
        </span>
      </div>
      <div className="composer-body">
        <textarea
          ref={ref}
          value={draft}
          placeholder={agent ? t('給 {name} 的指示…（支援中文輸入法與多行）', { name: agent.name }) : t('輸入要送到終端機的文字…')}
          onChange={(e) => setDraft(tab.id, e.target.value)}
          onPaste={onPaste}
          onDrop={onDrop}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            const mod = isMac ? e.metaKey : e.ctrlKey
            if (e.key === 'Enter' && mod) {
              e.preventDefault()
              submit()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              focusTerminal()
            } else if (e.key === 'ArrowUp' && mod && history.length) {
              e.preventDefault()
              const i = Math.min(history.length - 1, hIdx + 1)
              setHIdx(i)
              setDraft(tab.id, history[i])
            } else if (e.key === 'ArrowDown' && mod) {
              e.preventDefault()
              const i = hIdx - 1
              setHIdx(Math.max(-1, i))
              setDraft(tab.id, i >= 0 ? history[i] : '')
            }
          }}
          rows={3}
        />
        <div className="composer-actions">
          <button
            className="icon-btn"
            title={t('上傳剪貼簿圖片並插入路徑')}
            disabled={uploading}
            onClick={async () => {
              try {
                setUploading(true)
                const p = await api.agents.pasteClipboardImage(tab.connId)
                if (p) insert(p + ' ')
                else toast(t('剪貼簿裡沒有圖片'), 'info')
              } catch (e) {
                toastError(e)
              } finally {
                setUploading(false)
              }
            }}
          >
            <ImagePlus size={16} />
          </button>
          <button className="btn btn-primary send-btn" onClick={submit} title={t('送出（{sendKey}）', { sendKey })}>
            <SendHorizontal size={15} /> {t('送出')}
          </button>
        </div>
      </div>
    </div>
  )
}
