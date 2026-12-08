import { useEffect, useRef } from 'react'
import { AgentsPanel } from './components/AgentsPanel'
import { CommandPanel } from './components/CommandPanel'
import { DialogHost, PromptHost } from './components/Dialogs'
import { EditorView } from './components/EditorView'
import { FilesPanel } from './components/FilesPanel'
import { ActivityBar, StatusBar, TabBar, Toasts, Welcome } from './components/Layout'
import { ProfileDialog } from './components/ProfileDialog'
import { openProfileEditor, SessionsPanel } from './components/SessionsPanel'
import { SettingsDialog } from './components/SettingsDialog'
import { SudoRunDialog } from './components/SudoRunDialog'
import { TerminalView } from './components/TerminalView'
import { ToolsPanel } from './components/ToolsPanel'
import {
  api,
  closeTab,
  cycleTab,
  init,
  isMac,
  openLocalFile,
  openTerminal,
  saveSettings,
  setPanel,
  showPanel,
  useStore
} from './store'
import { t as tt } from '@shared/i18n'
import { clampSideFont, SIDE_FONT } from '@shared/agents'

function SidePanel(): React.JSX.Element | null {
  const panel = useStore((s) => s.panel)
  const sideFont = clampSideFont(useStore((s) => s.settings.sideFontSize))
  const dragging = useRef(false)
  const asideRef = useRef<HTMLElement>(null)

  // 滑鼠在左側面板上時，按住 Ctrl 捲動滾輪調整文字大小（觸控板縮放手勢也會帶 ctrlKey）。
  // 需要 passive: false 才能阻止預設行為，所以不用 React 的 onWheel。
  useEffect(() => {
    const el = asideRef.current
    if (!el) return
    let acc = 0
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey || e.deltaY === 0) return
      e.preventDefault()
      acc += e.deltaY
      if (Math.abs(acc) < 50) return
      const step = acc < 0 ? 1 : -1
      acc = 0
      const cur = clampSideFont(useStore.getState().settings.sideFontSize)
      const next = clampSideFont(cur + step)
      if (next === cur) return
      // 先更新畫面，再存檔；連續捲動時下一次讀到的就是新值
      useStore.setState((st) => ({ settings: { ...st.settings, sideFontSize: next } }))
      void saveSettings({ sideFontSize: next })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [panel])

  if (!panel) return null
  const onDown = (e: React.MouseEvent): void => {
    e.preventDefault()
    dragging.current = true
    const move = (ev: MouseEvent): void => {
      const w = Math.max(220, Math.min(640, ev.clientX - 48))
      document.documentElement.style.setProperty('--side-w', `${w}px`)
    }
    const up = (ev: MouseEvent): void => {
      dragging.current = false
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      try {
        localStorage.setItem('yt.sideWidth', String(Math.max(220, Math.min(640, ev.clientX - 48))))
      } catch {
        /* ignore */
      }
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  return (
    <aside ref={asideRef} className="side" style={{ '--fs': sideFont / SIDE_FONT.base } as React.CSSProperties}>
      {panel === 'sessions' && <SessionsPanel />}
      {panel === 'files' && <FilesPanel />}
      {panel === 'agents' && <AgentsPanel />}
      {panel === 'tools' && <ToolsPanel />}
      {panel === 'commands' && <CommandPanel />}
      <div className="side-resizer" onMouseDown={onDown} />
    </aside>
  )
}

function Workspace(): React.JSX.Element {
  const tabs = useStore((s) => s.tabs)
  const active = useStore((s) => s.activeTabId)
  return (
    <main className="workspace">
      {tabs.length > 0 && <TabBar />}
      <div className="tab-content">
        {tabs.length === 0 && <Welcome />}
        {tabs.map((t) =>
          t.kind === 'terminal' ? (
            <TerminalView key={t.id} tab={t} active={t.id === active} />
          ) : (
            <EditorView key={t.id} tab={t} active={t.id === active} />
          )
        )}
      </div>
    </main>
  )
}

function handleMenu(action: string): void {
  if (action === 'new-profile') openProfileEditor()
  else if (action === 'open-local') void openLocalFile()
  else if (action === 'settings') useStore.setState({ settingsOpen: true })
  else if (action.startsWith('panel:')) showPanel(action.slice(6) as never)
}

export function App(): React.JSX.Element {
  const ready = useStore((s) => s.ready)
  const theme = useStore((s) => s.settings.theme)
  // 切換語言時整個介面重新繪製（各元件以 t() 取字串，不需重新開啟分頁）
  useStore((s) => s.settings.lang)

  useEffect(() => {
    void init()
    const off = window.ytMenu.on(handleMenu)
    // 全域快捷鍵（Windows/Linux 沒有原生選單，由這裡處理）
    const onKey = (e: KeyboardEvent): void => {
      const mod = isMac ? e.metaKey : e.ctrlKey
      const k = e.key.toLowerCase()
      const s = useStore.getState()
      let handled = true
      if (mod && e.shiftKey && k === 't') {
        if (s.focusConnId && s.conns[s.focusConnId]?.status === 'connected') openTerminal(s.focusConnId)
      } else if (mod && e.shiftKey && k === 'w') {
        if (s.activeTabId) void closeTab(s.activeTabId)
      } else if (e.ctrlKey && e.key === 'Tab') cycleTab(e.shiftKey ? -1 : 1)
      else if (e.ctrlKey && e.key === 'PageDown') cycleTab(1)
      else if (e.ctrlKey && e.key === 'PageUp') cycleTab(-1)
      else if (!isMac && mod && e.shiftKey && k === 'n') openProfileEditor()
      else if (!isMac && mod && e.shiftKey && k === 'o') void openLocalFile()
      else if (!isMac && mod && !e.shiftKey && e.key === ',') useStore.setState({ settingsOpen: true })
      else if (mod && !e.shiftKey && !e.altKey && ['1', '2', '3', '4', '5'].includes(e.key))
        setPanel((['sessions', 'files', 'agents', 'tools', 'commands'] as const)[Number(e.key) - 1])
      else if (!isMac && (e.key === 'F12' || (e.ctrlKey && e.shiftKey && k === 'i'))) void api.app.toggleDevTools()
      else if (!isMac && e.key === 'F11') void api.app.toggleFullscreen()
      else handled = false
      if (handled) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    window.addEventListener('keydown', onKey, true)
    // 讓主程序在關閉視窗前知道有幾個檔案尚未儲存
    let lastDirty = -1
    const unsub = useStore.subscribe((st) => {
      const n = st.tabs.filter((t) => t.kind === 'editor' && t.dirty).length
      if (n !== lastDirty) {
        lastDirty = n
        api.app.setDirtyCount(n)
      }
    })
    return () => {
      off()
      unsub()
      window.removeEventListener('keydown', onKey, true)
    }
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  if (!ready) return <div className="loading">{tt('YuntechTTY 啟動中…')}</div>
  return (
    <div className="app">
      <div className="main-row">
        <ActivityBar />
        <SidePanel />
        <Workspace />
      </div>
      <StatusBar />
      <ProfileDialog />
      <SettingsDialog />
      <SudoRunDialog />
      <DialogHost />
      <PromptHost />
      <Toasts />
    </div>
  )
}
