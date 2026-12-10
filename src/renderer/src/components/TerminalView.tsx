import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { SearchAddon } from '@xterm/addon-search'
import { WebLinksAddon } from '@xterm/addon-web-links'
import {
  Bot,
  ChevronDown,
  ChevronUp,
  Copy,
  KeyRound,
  Lightbulb,
  MessageSquareText,
  Minus,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  X
} from 'lucide-react'
import {
  agentsList,
  api,
  connLabel,
  isMac,
  reopenTerminal,
  showPanel,
  toast,
  toastError,
  updateTerm,
  useStore,
  type TerminalTab
} from '../store'
import { registerTerm, registerXterm, safePaste } from '../termRegistry'
import { parseOsc52 } from '@shared/text'
import { XTERM_DARK, XTERM_LIGHT } from '../themes'
import { AiPanel } from './AiPanel'
import { fsStyle, useCtrlWheelFont } from '../fontScale'
import { Composer } from './Composer'
import { X11NoticeBar } from './X11Panel'
import { t as tt } from '@shared/i18n'

const SHIFT_ENTER: Record<string, string> = { 'esc-cr': '\x1b\r', lf: '\n', cr: '\r' }

const debugTerms = new Map<string, Terminal>()
;(window as unknown as { __yt: unknown }).__yt = {
  text(id?: string): string {
    const term = id ? debugTerms.get(id) : debugTerms.get(useStore.getState().activeTabId ?? '')
    if (!term) return ''
    const b = term.buffer.active
    const lines: string[] = []
    for (let i = Math.max(0, b.length - 300); i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '')
    return lines.join('\n')
  },
  /** 測試用：目前分頁可見範圍中第一個 needle 的畫面座標（假設它前面沒有全形字） */
  locate(needle: string): { x: number; y: number; x2: number } | null {
    const term = debugTerms.get(useStore.getState().activeTabId ?? '')
    const screen = term?.element?.querySelector('.xterm-screen')
    if (!term || !screen) return null
    const rect = screen.getBoundingClientRect()
    const cw = rect.width / term.cols
    const ch = rect.height / term.rows
    const b = term.buffer.active
    for (let r = 0; r < term.rows; r++) {
      const c = (b.getLine(b.viewportY + r)?.translateToString(true) ?? '').indexOf(needle)
      if (c >= 0) return { x: rect.left + (c + 0.2) * cw, y: rect.top + (r + 0.5) * ch, x2: rect.left + (c + needle.length + 0.3) * cw }
    }
    return null
  }
}

/** 一般終端機與 AI 代理共用的終端機分頁 */
export function TerminalView({ tab, active }: { tab: TerminalTab; active: boolean }): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const searchRef = useRef<SearchAddon | null>(null)
  const tabRef = useRef(tab)
  tabRef.current = tab
  const settings = useStore((s) => s.settings)
  const conn = useStore((s) => s.conns[tab.connId])
  const [fontSize, setFontSize] = useState(settings.termFontSize)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchText, setSearchText] = useState('')
  const [ready, setReady] = useState(false)
  const [aiMounted, setAiMounted] = useState(!!tab.aiOpen)
  const aiFont = useStore((s) => s.settings.aiFontSize)
  const aiDockRef = useRef<HTMLDivElement>(null)
  useCtrlWheelFont(aiDockRef, 'aiFontSize', aiMounted)
  useEffect(() => {
    if (tab.aiOpen) setAiMounted(true)
  }, [tab.aiOpen])

  const paste = async (): Promise<void> => {
    const term = termRef.current
    if (!term || tabRef.current.status !== 'open') return
    try {
      const text = await api.clipboard.readText()
      if (text) {
        safePaste(term, text)
        return
      }
      // 剪貼簿是圖片：上傳到遠端並貼上路徑（適合 Claude Code 等代理讀取截圖）
      const p = await api.agents.pasteClipboardImage(tabRef.current.connId)
      if (p) {
        safePaste(term, p + ' ')
        toast(tt('已上傳剪貼簿圖片並貼上遠端路徑'), 'success')
      }
    } catch (e) {
      toastError(e, tt('貼上失敗'))
    }
  }

  const copySelection = (): boolean => {
    const sel = termRef.current?.getSelection()
    if (!sel) return false
    void api.clipboard.writeText(sel)
    return true
  }

  /**
   * tmux（mouse on）、全螢幕程式會攔截滑鼠，拖曳時不會產生本程式的選取，
   * 而是由遠端程式選取後以 OSC 52 交回文字。這裡記下最近一次的拖曳與遠端複製，
   * 讓之後的 Ctrl+C 與「複製」按鈕知道使用者想複製什麼。
   */
  const dragRef = useRef<{ at: number; copied: boolean } | null>(null)
  const remoteCopyRef = useRef<{ text: string; at: number } | null>(null)

  /** 沒有可複製內容時的說明：程式攔截滑鼠時，提示按住 Shift（macOS 為 Option）拖曳 */
  const noSelectionHint = (): string =>
    termRef.current && termRef.current.modes.mouseTrackingMode !== 'none'
      ? tt('沒有選取的文字。這個程式會攔截滑鼠，請按住 {key} 再拖曳選取。', { key: isMac ? 'Option' : 'Shift' })
      : tt('沒有選取的文字')

  /** 工具列的「複製」：本程式的選取 → 最近兩分鐘內 tmux 等程式交回的選取 → 說明 */
  const copyFromToolbar = (): void => {
    if (copySelection()) {
      toast(tt('已複製'), 'success')
      return
    }
    const rc = remoteCopyRef.current
    if (rc && Date.now() - rc.at < 120_000) {
      void api.clipboard.writeText(rc.text)
      toast(tt('已複製'), 'success')
      return
    }
    toast(noSelectionHint(), 'info')
  }

  // 建立 xterm（每個分頁一次）
  useEffect(() => {
    const term = new Terminal({
      fontFamily: settings.termFontFamily,
      fontSize: settings.termFontSize,
      scrollback: settings.termScrollback,
      cursorStyle: settings.termCursorStyle,
      cursorBlink: settings.termCursorBlink,
      theme: settings.theme === 'light' ? XTERM_LIGHT : XTERM_DARK,
      allowProposedApi: true,
      macOptionIsMeta: true,
      // 程式攔截滑鼠時，macOS 按住 Option 拖曳仍可選取（其他平台是 Shift，xterm 內建）
      macOptionClickForcesSelection: true,
      rightClickSelectsWord: false,
      drawBoldTextInBrightColors: false,
      minimumContrastRatio: 1,
      // OSC 8 超連結（顯示文字可與實際網址不同）：與一般連結相同，需按住 Ctrl／⌘ 點擊，且只開 http(s)
      linkHandler: {
        allowNonHttpProtocols: false,
        activate: (e, uri) => {
          if (!/^https?:\/\//i.test(uri)) return
          if (e.ctrlKey || e.metaKey) void api.app.openExternal(uri)
          else toast(tt('按住 Ctrl（macOS 為 ⌘）再點擊即可開啟：{uri}', { uri }), 'info')
        }
      }
    })
    const fit = new FitAddon()
    const search = new SearchAddon()
    term.loadAddon(fit)
    term.loadAddon(search)
    term.loadAddon(new Unicode11Addon())
    term.unicode.activeVersion = '11'
    term.loadAddon(
      new WebLinksAddon((e, uri) => {
        if (e.ctrlKey || e.metaKey) void api.app.openExternal(uri)
        else toast(tt('按住 Ctrl（macOS 為 ⌘）再點擊即可開啟連結'), 'info')
      })
    )
    term.open(hostRef.current!)
    try {
      const webgl = new WebglAddon()
      webgl.onContextLoss(() => webgl.dispose())
      term.loadAddon(webgl)
    } catch {
      /* 不支援 WebGL 時使用 DOM renderer */
    }
    termRef.current = term
    fitRef.current = fit
    searchRef.current = search
    // 除錯／E2E 測試用：讀取終端機緩衝文字（內容本來就顯示在畫面上）
    debugTerms.set(tab.id, term)
    const unregisterXterm = registerXterm(tab.id, term)

    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true
      const mod = isMac ? e.metaKey : e.ctrlKey
      const key = e.key.toLowerCase()
      // 拖曳後按 Ctrl+C（macOS 為 ⌘C）：視為要複製，不送出中斷給遠端程式
      const copyKey = isMac ? e.metaKey && !e.shiftKey && key === 'c' : e.ctrlKey && !e.shiftKey && !e.altKey && key === 'c'
      if (copyKey && !term.hasSelection()) {
        const d = dragRef.current
        dragRef.current = null
        if (d && Date.now() - d.at < 15_000) {
          const rc = remoteCopyRef.current
          if (d.copied && rc) {
            void api.clipboard.writeText(rc.text)
            toast(tt('已複製選取內容'), 'success')
          } else toast(noSelectionHint(), 'info')
          return false
        }
      } else if (!['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) dragRef.current = null
      // 複製／貼上
      if (mod && e.shiftKey && key === 'c') {
        copySelection()
        return false
      }
      if (mod && e.shiftKey && key === 'v') {
        e.preventDefault()
        void paste()
        return false
      }
      if (!isMac && e.ctrlKey && !e.shiftKey && !e.altKey && key === 'c' && term.hasSelection()) {
        copySelection()
        term.clearSelection()
        return false
      }
      if (!isMac && e.ctrlKey && !e.shiftKey && !e.altKey && key === 'v') {
        e.preventDefault()
        void paste()
        return false
      }
      if (isMac && e.metaKey && key === 'v') {
        e.preventDefault()
        void paste()
        return false
      }
      // Shift+Enter：送出換行序列，讓 Claude Code 等代理可以多行輸入
      if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && e.key === 'Enter') {
        api.term.write(tabRef.current.id, SHIFT_ENTER[useStore.getState().settings.shiftEnter] ?? '\r')
        return false
      }
      if (mod && e.shiftKey && key === 'f') {
        setSearchOpen(true)
        return false
      }
      if (mod && !e.shiftKey && (e.key === '=' || e.key === '+')) {
        setFontSize((f) => Math.min(32, f + 1))
        return false
      }
      if (mod && !e.shiftKey && e.key === '-') {
        setFontSize((f) => Math.max(8, f - 1))
        return false
      }
      if (mod && !e.shiftKey && e.key === '0') {
        setFontSize(useStore.getState().settings.termFontSize)
        return false
      }
      return true
    })

    const dataSub = term.onData((d) => {
      const t = tabRef.current
      if (t.status === 'open') api.term.write(t.id, d)
      else if (t.status === 'closed' || t.status === 'disconnected' || t.status === 'error') {
        if (d === '\r' || d.toLowerCase() === 'r') void reopenTerminal(t.id)
      }
    })
    const binSub = term.onBinary((d) => {
      if (tabRef.current.status === 'open') api.term.write(tabRef.current.id, d)
    })
    const resizeSub = term.onResize(({ cols, rows }) => {
      if (tabRef.current.status === 'open') api.term.resize(tabRef.current.id, cols, rows)
    })
    const selSub = term.onSelectionChange(() => {
      if (useStore.getState().settings.copyOnSelect && term.hasSelection()) copySelection()
    })

    // OSC 52：遠端程式（tmux 滑鼠模式的拖曳選取、vim 等）寫入剪貼簿。讀取要求一律不回應
    const oscSub = term.parser.registerOscHandler(52, (data) => {
      if (!useStore.getState().settings.osc52Clipboard) return true
      const text = parseOsc52(data)
      if (!text) return true
      void api.clipboard.writeText(text)
      const d = dragRef.current
      const fromDrag = !!d && Date.now() - d.at < 3000
      if (fromDrag) d.copied = true
      remoteCopyRef.current = { text, at: Date.now() }
      toast(fromDrag ? tt('已複製選取內容') : tt('遠端程式已寫入剪貼簿'), 'success')
      return true
    })

    const unregister = registerTerm(tab.id, {
      data: (d) => {
        term.write(d, () => api.term.ack(tabRef.current.id, d.byteLength))
      },
      exit: (info) => {
        const msg =
          info.reason === 'disconnected'
            ? tt('\r\n\u001b[33m[連線已中斷] 按 Enter 或 R 重新連線\u001b[0m\r\n')
            : tt('\r\n\u001b[90m[工作階段已結束{v}] 按 Enter 開啟新的 shell\u001b[0m\r\n', { v: info.code != null ? tt('，結束代碼 {code}', { code: info.code }) : '' })
        term.write(msg)
      }
    })

    const el = hostRef.current!
    // 其他途徑的貼上（Linux 中鍵、選單）也先清理控制字元再送出
    const onPaste = (e: ClipboardEvent): void => {
      const text = e.clipboardData?.getData('text/plain')
      e.preventDefault()
      e.stopImmediatePropagation()
      if (text && tabRef.current.status === 'open') safePaste(term, text)
    }
    el.addEventListener('paste', onPaste, true)
    const onContext = (e: MouseEvent): void => {
      e.preventDefault()
      if (!useStore.getState().settings.rightClickPaste) return
      if (term.hasSelection()) {
        copySelection()
        term.clearSelection()
        toast(tt('已複製選取內容'), 'success')
      } else void paste()
    }
    el.addEventListener('contextmenu', onContext)
    // 偵測在攔截滑鼠的程式中拖曳（本程式沒有產生選取）
    let down: { x: number; y: number } | null = null
    const onMouseDown = (e: MouseEvent): void => {
      down = e.button === 0 ? { x: e.clientX, y: e.clientY } : null
      dragRef.current = null
    }
    const onMouseUp = (e: MouseEvent): void => {
      if (!down || e.button !== 0) return
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4
      down = null
      if (moved && !term.hasSelection() && term.modes.mouseTrackingMode !== 'none') {
        // OSC 52 可能比 mouseup 早到（同一批資料），保留已收到的結果
        const rc = remoteCopyRef.current
        dragRef.current = { at: Date.now(), copied: !!rc && Date.now() - rc.at < 300 }
      }
    }
    el.addEventListener('mousedown', onMouseDown, true)
    window.addEventListener('mouseup', onMouseUp, true)
    setReady(true)

    return () => {
      el.removeEventListener('mousedown', onMouseDown, true)
      window.removeEventListener('mouseup', onMouseUp, true)
      oscSub.dispose()
      el.removeEventListener('contextmenu', onContext)
      el.removeEventListener('paste', onPaste, true)
      unregister()
      dataSub.dispose()
      binSub.dispose()
      resizeSub.dispose()
      selSub.dispose()
      debugTerms.delete(tab.id)
      unregisterXterm()
      term.dispose()
      termRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.id])

  // 設定變更即時套用
  useEffect(() => {
    const term = termRef.current
    if (!term) return
    term.options.fontFamily = settings.termFontFamily
    term.options.cursorStyle = settings.termCursorStyle
    term.options.cursorBlink = settings.termCursorBlink
    term.options.scrollback = settings.termScrollback
    term.options.theme = settings.theme === 'light' ? XTERM_LIGHT : XTERM_DARK
    setFontSize(settings.termFontSize)
  }, [settings])

  useEffect(() => {
    const term = termRef.current
    if (!term) return
    term.options.fontSize = fontSize
    requestAnimationFrame(() => {
      try {
        fitRef.current?.fit()
      } catch {
        /* ignore */
      }
    })
  }, [fontSize])

  // 尺寸變化時重新計算行列
  useEffect(() => {
    const el = hostRef.current
    if (!el) return
    let raf = 0
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        if (el.offsetWidth > 0 && el.offsetHeight > 0) {
          try {
            fitRef.current?.fit()
          } catch {
            /* ignore */
          }
        }
      })
    })
    ro.observe(el)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [])

  useEffect(() => {
    if (active && ready) {
      requestAnimationFrame(() => {
        try {
          fitRef.current?.fit()
        } catch {
          /* ignore */
        }
        if (!document.activeElement?.closest('.composer')) termRef.current?.focus()
      })
    }
  }, [active, ready])

  // 開啟（或重新開啟）遠端 shell
  useEffect(() => {
    const term = termRef.current
    if (!ready || !term || tab.status !== 'pending') return
    if (!conn || conn.status !== 'connected') {
      if (conn?.status === 'connecting') return
      updateTerm(tab.id, { status: 'disconnected' })
      return
    }
    let cancelled = false
    try {
      fitRef.current?.fit()
    } catch {
      /* ignore */
    }
    if (tab.generation > 0) term.write(tt('\r\n\u001b[36m[重新連線中…]\u001b[0m\r\n'))
    api.term
      .open(tab.connId, tab.id, {
        cols: term.cols,
        rows: term.rows,
        initialCommand: tab.initialCommand,
        autoSudo: tab.autoSudo
      })
      .then(() => {
        if (!cancelled) updateTerm(tab.id, { status: 'open' })
      })
      .catch((e) => {
        const msg = String((e as Error).message).replace(/^.*?\[\w+\]\s*/, '')
        term.write(tt('\r\n\u001b[31m無法開啟終端機：{msg}\u001b[0m\r\n\u001b[90m按 Enter 重試\u001b[0m\r\n', { msg }))
        updateTerm(tab.id, { status: 'error', error: msg })
      })
    return () => {
      cancelled = true
    }
  }, [ready, tab.status, tab.generation, conn?.status, tab.connId, tab.id, tab.initialCommand, tab.autoSudo])

  const doSearch = (dir: 1 | -1): void => {
    if (!searchText) return
    const opts = { caseSensitive: false, decorations: { matchOverviewRuler: '#e8c46b', activeMatchColorOverviewRuler: '#2dd4bf', matchBackground: '#e8c46b55', activeMatchBackground: '#2dd4bf88' } }
    const ok = dir === 1 ? searchRef.current?.findNext(searchText, opts) : searchRef.current?.findPrevious(searchText, opts)
    if (!ok) toast(tt('找不到符合的文字'), 'info')
  }

  const fill = async (kind: 'sudo' | 'password'): Promise<void> => {
    try {
      await api.term.fill(tab.id, kind)
    } catch (e) {
      toastError(e)
    }
    termRef.current?.focus()
  }

  const agent = tab.agentId ? agentsList().find((a) => a.id === tab.agentId) : undefined
  const offline = tab.status === 'disconnected' || tab.status === 'error' || tab.status === 'closed'

  return (
    <div className="term-view" style={{ display: active ? 'flex' : 'none' }}>
      <div className="term-toolbar">
        <span className="dot" style={{ background: conn?.color || 'var(--accent)' }} />
        <span className="term-title">{connLabel(conn) || tab.title}</span>
        {tab.root && (
          <span className="badge badge-root">
            <ShieldAlert size={12} /> root
          </span>
        )}
        {agent && (
          <span className="badge badge-agent">
            <Bot size={12} /> {agent.name}
          </span>
        )}
        {tab.tmuxSession && <span className="badge" title={tt('斷線後可重新接回')}>tmux: {tab.tmuxSession}</span>}
        <span className="spacer" />
        {offline && (
          <button className="btn btn-sm btn-primary" onClick={() => reopenTerminal(tab.id)}>
            <RefreshCw size={13} /> {tab.status === 'closed' ? tt('開啟新的 shell') : tt('重新連線')}
          </button>
        )}
        <button className="icon-btn" title={tt('指令助手：用中文查詢 Linux／Python 指令（Ctrl+5）')} onClick={() => showPanel('commands')}>
          <Lightbulb size={15} />
        </button>
        <button
          className={`icon-btn ${tab.aiOpen ? 'on' : ''}`}
          title={tt('AI 助理：自動翻譯回覆為繁體中文、AI 摘要')}
          onClick={() => updateTerm(tab.id, { aiOpen: !tab.aiOpen })}
        >
          <Sparkles size={15} />
        </button>
        <button
          className={`icon-btn ${tab.composerOpen ? 'on' : ''}`}
          title={tt('AI 輸入框（適合輸入中文與多行指令）')}
          onClick={() => updateTerm(tab.id, { composerOpen: !tab.composerOpen })}
        >
          <MessageSquareText size={15} />
        </button>
        <button className="icon-btn" title={tt('填入 sudo 密碼')} onClick={() => fill('sudo')} disabled={tab.status !== 'open'}>
          <KeyRound size={15} />
        </button>
        <button className="icon-btn" title={tt('搜尋（{v}+Shift+F）', { v: isMac ? '⌘' : 'Ctrl' })} onClick={() => setSearchOpen((v) => !v)}>
          <Search size={15} />
        </button>
        <button className="icon-btn" title={tt('複製選取內容')} onClick={copyFromToolbar}>
          <Copy size={15} />
        </button>
        <button className="icon-btn" title={tt('縮小字體')} onClick={() => setFontSize((f) => Math.max(8, f - 1))}>
          <Minus size={15} />
        </button>
        <span className="font-size">{fontSize}</span>
        <button className="icon-btn" title={tt('放大字體')} onClick={() => setFontSize((f) => Math.min(32, f + 1))}>
          <Plus size={15} />
        </button>
      </div>

      {tab.prompt && tab.status === 'open' && (
        <div className="prompt-bar">
          <KeyRound size={15} />
          <span>{tab.prompt === 'sudo' ? tt('偵測到 sudo 密碼提示') : tt('偵測到密碼提示')}</span>
          <button className="btn btn-sm btn-primary" onClick={() => fill(tab.prompt === 'sudo' ? 'sudo' : 'password')}>
            {tab.prompt === 'sudo' ? tt('填入 sudo 密碼') : tt('輸入密碼…')}
          </button>
          {tab.prompt === 'password' && (
            <button className="btn btn-sm" onClick={() => fill('sudo')}>
              {tt('當作 sudo 密碼填入')}
            </button>
          )}
          <span className="spacer" />
          <button className="icon-btn" title={tt('略過')} onClick={() => updateTerm(tab.id, { prompt: null })}>
            <X size={14} />
          </button>
        </div>
      )}

      <X11NoticeBar tab={tab} />

      {searchOpen && (
        <div className="search-bar">
          <Search size={14} />
          <input
            autoFocus
            value={searchText}
            placeholder={tt('搜尋終端機內容…')}
            onChange={(e) => setSearchText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') doSearch(e.shiftKey ? -1 : 1)
              if (e.key === 'Escape') {
                setSearchOpen(false)
                searchRef.current?.clearDecorations()
                termRef.current?.focus()
              }
            }}
          />
          <button className="icon-btn" title={tt('上一個')} onClick={() => doSearch(-1)}>
            <ChevronUp size={14} />
          </button>
          <button className="icon-btn" title={tt('下一個')} onClick={() => doSearch(1)}>
            <ChevronDown size={14} />
          </button>
          <button
            className="icon-btn"
            onClick={() => {
              setSearchOpen(false)
              searchRef.current?.clearDecorations()
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      <div className="term-main">
        <div className="term-host" ref={hostRef} onClick={() => termRef.current?.focus()} />
        {aiMounted && (
          <div ref={aiDockRef} className="ai-dock" style={{ ...fsStyle(aiFont), display: tab.aiOpen ? 'flex' : 'none' }}>
            <AiPanel
              tab={tab}
              getSelection={() => termRef.current?.getSelection() ?? ''}
              getScreenText={() => {
                const term = termRef.current
                if (!term) return ''
                const b = term.buffer.active
                const lines: string[] = []
                for (let i = Math.max(0, b.length - 1500); i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '')
                return lines.join('\n').replace(/\n{3,}/g, '\n\n')
              }}
            />
          </div>
        )}
      </div>

      {tab.composerOpen && (
        <Composer
          tab={tab}
          agent={agent}
          send={(text) => {
            const term = termRef.current
            if (!term || tab.status !== 'open') {
              toast(tt('終端機未連線'), 'warn')
              return false
            }
            if (text) safePaste(term, text)
            setTimeout(() => api.term.write(tab.id, '\r'), text ? 80 : 0)
            return true
          }}
          sendRaw={(seq) => {
            if (tab.status === 'open') api.term.write(tab.id, seq)
            termRef.current?.focus()
          }}
          focusTerminal={() => termRef.current?.focus()}
        />
      )}
    </div>
  )
}
