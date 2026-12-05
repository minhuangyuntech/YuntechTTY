import { useState } from 'react'
import {
  ArrowRightLeft,
  Bot,
  CircleAlert,
  CircleCheck,
  FileCode2,
  FolderTree,
  HardDrive,
  Info,
  KeyRound,
  Lightbulb,
  Plus,
  Server,
  Settings as Gear,
  ShieldAlert,
  SquareTerminal,
  TriangleAlert,
  Wrench,
  X,
  Monitor
} from 'lucide-react'
import {
  closeTab,
  connLabel,
  duplicateTerminal,
  openLocalFile,
  openRootShell,
  openTerminal,
  quickConnect,
  reopenTerminal,
  setActiveTab,
  setPanel,
  useStore,
  connect,
  type PanelId,
  type Tab
} from '../store'
import { useContextMenu } from './ContextMenu'
import { openProfileEditor } from './SessionsPanel'
import { t as tt, tk } from '@shared/i18n'

const PANELS: { id: PanelId; icon: React.ReactNode; label: string }[] = [
  { id: 'sessions', icon: <Server size={20} />, label: tk('連線（Ctrl+1）') },
  { id: 'files', icon: <FolderTree size={20} />, label: tk('檔案（Ctrl+2）') },
  { id: 'agents', icon: <Bot size={20} />, label: tk('AI 代理（Ctrl+3）') },
  { id: 'tools', icon: <Wrench size={20} />, label: tk('工具：sudo、連接埠轉送（Ctrl+4）') },
  { id: 'commands', icon: <Lightbulb size={20} />, label: tk('指令助手：Linux／Python 指令查詢與建議（Ctrl+5）') }
]

export function ActivityBar(): React.JSX.Element {
  const panel = useStore((s) => s.panel)
  return (
    <nav className="activity-bar">
      <div className="logo" title="YuntechTTY">
        <span>Y</span>
      </div>
      {PANELS.map((p) => (
        <button key={p.id} className={`act-btn ${panel === p.id ? 'on' : ''}`} title={tt(p.label)} onClick={() => setPanel(p.id)}>
          {p.icon}
        </button>
      ))}
      <span className="spacer" />
      <button className="act-btn" title={tt('設定（Ctrl+,）')} onClick={() => useStore.setState({ settingsOpen: true })}>
        <Gear size={20} />
      </button>
    </nav>
  )
}

function tabIcon(t: Tab): React.ReactNode {
  if (t.kind === 'editor') return t.source.type === 'local' ? <HardDrive size={13} /> : <FileCode2 size={13} />
  if (t.root) return <ShieldAlert size={13} className="root-icon" />
  if (t.agentId) return <Bot size={13} className="agent-icon" />
  return <SquareTerminal size={13} />
}

export function TabBar(): React.JSX.Element {
  const tabs = useStore((s) => s.tabs)
  const active = useStore((s) => s.activeTabId)
  const focusConn = useStore((s) => s.focusConnId)
  const conns = useStore((s) => s.conns)
  const { menu, open } = useContextMenu()

  const tabMenu = (e: React.MouseEvent, t: Tab): void => {
    e.preventDefault()
    open(e, [
      ...(t.kind === 'terminal'
        ? [
            { label: tt('複製分頁（新的 shell）'), onClick: () => duplicateTerminal(t.id) },
            { label: tt('重新連線／開新 shell'), onClick: () => void reopenTerminal(t.id) },
            { type: 'sep' as const }
          ]
        : []),
      { label: tt('關閉'), hint: 'Ctrl+Shift+W', onClick: () => void closeTab(t.id) },
      {
        label: tt('關閉其他分頁'),
        onClick: async () => {
          for (const x of useStore.getState().tabs) if (x.id !== t.id) await closeTab(x.id)
        }
      }
    ])
  }

  const plusMenu = (e: React.MouseEvent): void => {
    const c = focusConn ? conns[focusConn] : undefined
    const live = c?.status === 'connected'
    open(e, [
      { label: live ? tt('新終端機（{title}）', { title: c!.title }) : tt('新終端機（請先連線）'), disabled: !live, hint: 'Ctrl+Shift+T', onClick: () => focusConn && openTerminal(focusConn) },
      { label: tt('開啟 root shell（sudo -i）'), disabled: !live, onClick: () => focusConn && openRootShell(focusConn) },
      { type: 'sep' },
      { label: tt('開啟本機檔案…'), hint: 'Ctrl+Shift+O', onClick: () => void openLocalFile() },
      { label: tt('新增連線…'), hint: 'Ctrl+Shift+N', onClick: () => openProfileEditor() }
    ])
  }

  return (
    <div className="tab-bar">
      <div className="tabs">
        {tabs.map((t) => {
          const c = t.kind === 'terminal' ? conns[t.connId] : t.source.type === 'remote' ? conns[t.source.connId] : undefined
          const offline = t.kind === 'terminal' && t.status !== 'open' && t.status !== 'pending'
          return (
            <div
              key={t.id}
              className={`tab ${t.id === active ? 'on' : ''} ${offline ? 'offline' : ''} ${t.kind === 'terminal' && t.root ? 'root' : ''}`}
              onClick={() => setActiveTab(t.id)}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault()
                  void closeTab(t.id)
                }
              }}
              onContextMenu={(e) => tabMenu(e, t)}
              title={t.kind === 'editor' ? t.source.path : `${t.title}${c ? ' — ' + connLabel(c) : ''}`}
            >
              {c?.color && <span className="tab-color" style={{ background: c.color }} />}
              {tabIcon(t)}
              <span className="tab-title">{t.title}</span>
              {t.kind === 'terminal' && t.prompt && <KeyRound size={12} className="prompt-icon" />}
              {t.kind === 'editor' && t.dirty ? (
                <span className="dirty" onClick={(e) => (e.stopPropagation(), void closeTab(t.id))}>
                  ●
                </span>
              ) : (
                <button
                  className="tab-close"
                  onClick={(e) => {
                    e.stopPropagation()
                    void closeTab(t.id)
                  }}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          )
        })}
      </div>
      <button className="icon-btn tab-plus" title={tt('新分頁')} onClick={plusMenu}>
        <Plus size={16} />
      </button>
      {menu}
    </div>
  )
}

export function StatusBar(): React.JSX.Element {
  const focus = useStore((s) => (s.focusConnId ? s.conns[s.focusConnId] : undefined))
  const allTransfers = useStore((s) => s.transfers)
  const allForwards = useStore((s) => s.forwards)
  const transfers = allTransfers.filter((t) => t.status === 'running')
  const forwards = allForwards.filter((f) => f.status === 'listening')
  const nconn = useStore((s) => Object.values(s.conns).filter((c) => c.status === 'connected').length)
  const version = useStore((s) => s.appVersion)
  return (
    <footer className="status-bar">
      {focus ? (
        <span className="sb-item">
          <span className={`status-dot ${focus.status}`} />
          {connLabel(focus)}
          {focus.status === 'error' && focus.error ? ` — ${focus.error}` : ''}
          {focus.sudoCached && (
            <span className="sb-sudo" title={tt('sudo 密碼已快取')}>
              <KeyRound size={11} /> sudo
            </span>
          )}
          {focus.status === 'connected' && focus.x11 && (focus.x11.enabled || focus.x11.active > 0) && (
            <span
              className={`sb-x11 ${focus.x11.refused || focus.x11.lastError ? 'warn' : focus.x11.active ? 'on' : ''}`}
              title={focus.x11.lastError ?? tt('X11 轉送到 {display}，目前 {active} 個視窗連線', { display: focus.x11.display, active: focus.x11.active })}
            >
              <Monitor size={11} /> X11{focus.x11.active ? ` ${focus.x11.active}` : ''}
            </span>
          )}
        </span>
      ) : (
        <span className="sb-item muted">{tt('未連線')}</span>
      )}
      {nconn > 1 && <span className="sb-item muted">{tt('{nconn} 條連線', { nconn })}</span>}
      {transfers.length > 0 && (
        <span className="sb-item">
          <ArrowRightLeft size={11} /> {tt('傳輸中 {length}', { length: transfers.length })}
        </span>
      )}
      {forwards.length > 0 && <span className="sb-item">{tt('轉送 {v}', { v: forwards.map((f) => ':' + f.localPort).join(' ') })}</span>}
      <span className="spacer" />
      <span className="sb-item muted">YuntechTTY {version}</span>
    </footer>
  )
}

export function Toasts(): React.JSX.Element {
  const toasts = useStore((s) => s.toasts)
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} onClick={() => useStore.setState((s) => ({ toasts: s.toasts.filter((x) => x.id !== t.id) }))}>
          {t.kind === 'success' ? <CircleCheck size={15} /> : t.kind === 'error' ? <CircleAlert size={15} /> : t.kind === 'warn' ? <TriangleAlert size={15} /> : <Info size={15} />}
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  )
}

export function Welcome(): React.JSX.Element {
  const profiles = useStore((s) => s.profiles)
  const [q, setQ] = useState('')
  const recent = [...profiles].sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0)).slice(0, 6)
  return (
    <div className="welcome">
      <div className="welcome-inner">
        <div className="brand">
          <div className="brand-mark">Y</div>
          <div>
            <h1>YuntechTTY</h1>
            <p>{tt('SSH 終端機・遠端檔案・程式碼編輯・AI 代理指揮中心')}</p>
          </div>
        </div>
        <div className="welcome-quick">
          <input
            autoFocus
            value={q}
            placeholder={tt('快速連線：輸入 user@host 或 user@host:port 後按 Enter')}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && q.trim()) {
                void quickConnect(q)
                setQ('')
              }
            }}
            spellCheck={false}
          />
        </div>
        <div className="welcome-grid">
          <div className="welcome-col">
            <h3>{tt('最近的連線')}</h3>
            {recent.length === 0 && <div className="muted">{tt('尚無連線設定')}</div>}
            {recent.map((p) => (
              <button key={p.id} className="recent" onClick={() => void connect(p.id)}>
                <span className="p-color" style={{ background: p.color || 'var(--border)' }} />
                <span className="r-name">{p.name}</span>
                <span className="r-sub">
                  {p.username}@{p.host}
                </span>
              </button>
            ))}
            <div className="welcome-actions">
              <button className="btn btn-primary" onClick={() => openProfileEditor()}>
                <Plus size={14} /> {tt('新增連線')}
              </button>
              <button className="btn" onClick={() => void openLocalFile()}>
                <HardDrive size={14} /> {tt('開啟本機檔案')}
              </button>
            </div>
          </div>
          <div className="welcome-col">
            <h3>{tt('從這裡開始')}</h3>
            <ul className="tips">
              <li>
                <b>{tt('連線')}</b>{tt('：雙擊連線設定即可登入，同一連線可開多個終端機分頁。')}
              </li>
              <li>
                <b>{tt('檔案')}</b>{tt('：拖放上傳、雙擊編輯遠端檔案，權限不足時可改用 sudo。')}
              </li>
              <li>
                <b>{tt('AI 代理')}</b>{tt('：在遠端以 tmux 啟動 Claude Code、Codex、pi，用下方的 AI 輸入框以中文下指令，斷線也不中斷。')}
              </li>
              <li>
                <b>sudo</b>{tt('：一鍵 root shell；終端機出現 sudo 密碼提示時會跳出「填入密碼」。')}
              </li>
              <li>
                <b>{tt('貼上圖片')}</b>{tt('：在 AI 輸入框或終端機貼上截圖，會自動上傳到遠端並插入路徑。')}
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  )
}
