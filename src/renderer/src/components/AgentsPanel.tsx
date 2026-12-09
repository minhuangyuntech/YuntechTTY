import { useCallback, useEffect, useState } from 'react'
import { BookOpen, Bot, ChevronDown, Download, FolderInput, LogIn, Play, Plus, RefreshCw, Trash2, Unplug } from 'lucide-react'
import { posix, tmuxAttachCommand } from '@shared/shell'
import type { AgentAction, AgentDef, RemoteEnvInfo, TmuxSession } from '@shared/types'
import {
  agentsList,
  api,
  dialogs,
  launchAgent,
  openTerminal,
  runInNewTerminal,
  saveSettings,
  toast,
  toastError,
  uid,
  useStore
} from '../store'
import { ConnPicker } from './ConnPicker'
import { useContextMenu } from './ContextMenu'
import { getLang, t } from '@shared/i18n'

export function AgentsPanel(): React.JSX.Element {
  const connId = useStore((s) => s.focusConnId)
  const conn = useStore((s) => (s.focusConnId ? s.conns[s.focusConnId] : undefined))
  const filesCwd = useStore((s) => (s.focusConnId ? s.filesCwd[s.focusConnId] : undefined))
  const settings = useStore((s) => s.settings)
  const [env, setEnv] = useState<RemoteEnvInfo | null>(null)
  const [detecting, setDetecting] = useState(false)
  const [sessions, setSessions] = useState<TmuxSession[]>([])
  const [cwd, setCwd] = useState('')
  const [args, setArgs] = useState<Record<string, string>>({})
  const { menu, open } = useContextMenu()
  const connected = conn?.status === 'connected'
  const agents = agentsList()

  useEffect(() => {
    setCwd(filesCwd ?? conn?.homeDir ?? '')
  }, [filesCwd, conn?.homeDir, connId])

  const detect = useCallback(async () => {
    if (!connId || !connected) return
    setDetecting(true)
    try {
      const [e, s] = await Promise.all([
        api.agents.detect(connId, agentsList().map((a) => ({ id: a.id, command: a.command }))),
        api.agents.tmuxList(connId)
      ])
      setEnv(e)
      setSessions(s)
    } catch (e) {
      toastError(e, t('偵測失敗'))
    } finally {
      setDetecting(false)
    }
  }, [connId, connected])

  useEffect(() => {
    setEnv(null)
    setSessions([])
    void detect()
  }, [detect, settings.customAgents.length])

  const refreshSessions = async (): Promise<void> => {
    if (connId) setSessions(await api.agents.tmuxList(connId).catch(() => []))
  }

  const useTmux = settings.agentUseTmux && !!env?.tmux

  const start = (a: AgentDef): void => {
    if (!connId) return
    const dir = cwd.trim() || conn?.homeDir || '~'
    launchAgent(connId, a, { cwd: dir, args: args[a.id], tmux: useTmux })
    setTimeout(() => void refreshSessions(), 2500)
  }

  const runAction = async (a: AgentDef, act: AgentAction, kind: 'install' | 'login'): Promise<void> => {
    if (!connId) return
    if (act.forwardPort) {
      try {
        await api.fwd.add(connId, { id: `agent-${act.forwardPort}`, localPort: act.forwardPort, remoteHost: '127.0.0.1', remotePort: act.forwardPort, label: t('{name} 登入', { name: a.name }) })
        toast(t('已建立本機 {forwardPort} → 遠端 localhost:{forwardPort2} 轉送', { forwardPort: act.forwardPort, forwardPort2: act.forwardPort }), 'success')
      } catch (e) {
        toastError(e, t('建立轉送失敗'))
        return
      }
    }
    if (act.hint) toast(t(act.hint), 'info')
    runInNewTerminal(connId, act.command, `${kind === 'install' ? t('安裝') : t('登入')} ${a.name}`)
    if (kind === 'install') setTimeout(() => toast(t('安裝完成後請按「重新偵測」'), 'info'), 1500)
  }

  const actionMenu = (e: React.MouseEvent, a: AgentDef, kind: 'install' | 'login'): void => {
    const acts = (kind === 'install' ? a.install : a.login) ?? []
    open(
      e,
      acts.map((act) => ({ label: t(act.label), hint: act.command.length > 34 ? act.command.slice(0, 32) + '…' : act.command, onClick: () => void runAction(a, act, kind) }))
    )
  }

  const addCustom = async (): Promise<void> => {
    const name = await dialogs.input({ title: t('新增自訂 AI 代理'), label: t('顯示名稱'), placeholder: t('例：OpenCode、Aider') })
    if (!name) return
    const command = await dialogs.input({ title: t('新增自訂 AI 代理'), label: t('啟動指令（遠端 shell 中輸入的指令）'), placeholder: t('例：opencode') })
    if (!command) return
    const def: AgentDef = { id: 'custom-' + uid().slice(0, 8), name, command }
    await saveSettings({ customAgents: [...settings.customAgents, def] })
  }

  const removeCustom = async (a: AgentDef): Promise<void> => {
    if (!(await dialogs.confirm({ title: t('移除自訂代理'), message: t('移除「{name}」？', { name: a.name }), okLabel: t('移除'), danger: true }))) return
    await saveSettings({ customAgents: settings.customAgents.filter((x) => x.id !== a.id) })
  }

  const attach = (s: TmuxSession): void => {
    if (!connId) return
    const agentId = /^yt-([^-]+)/.exec(s.name)?.[1]
    const agent = agents.find((a) => a.id === agentId)
    const cmd = tmuxAttachCommand(s.name)
    openTerminal(connId, { title: agent ? `${agent.name} · ${s.name.replace(/^yt-[^-]+-/, '')}` : `tmux · ${s.name}`, initialCommand: cmd, reopenCommand: cmd, agentId: agent?.id, tmuxSession: s.name, composerOpen: !!agent })
  }

  const kill = async (s: TmuxSession): Promise<void> => {
    if (!connId) return
    if (!(await dialogs.confirm({ title: t('結束 tmux 工作階段'), message: t('結束「{name}」？其中執行的程式（包含 AI 代理）會被終止。', { name: s.name }), danger: true, okLabel: t('結束') }))) return
    await api.agents.tmuxKill(connId, s.name).catch((e) => toastError(e))
    void refreshSessions()
  }

  return (
    <div className="panel agents-panel">
      <div className="panel-header">
        <span className="panel-title">{t('AI 代理')}</span>
        <span className="spacer" />
        <button className="icon-btn" title={t('新增自訂代理')} onClick={() => void addCustom()}>
          <Plus size={16} />
        </button>
        <button className="icon-btn" title={t('重新偵測')} onClick={() => void detect()} disabled={!connected}>
          <RefreshCw size={15} className={detecting ? 'spin' : ''} />
        </button>
      </div>
      <ConnPicker />
      {!connected ? (
        <div className="empty">{t('連上遠端主機後，就能在這裡啟動並指揮 Claude Code、Codex、pi 等程式碼代理。')}</div>
      ) : (
        <div className="panel-scroll">
          <div className="section">
            <label className="field-label">{t('工作目錄')}</label>
            <div className="input-btn">
              <input value={cwd} onChange={(e) => setCwd(e.target.value)} spellCheck={false} />
              <button className="icon-btn" title={t('使用檔案面板目前位置')} onClick={() => setCwd(filesCwd ?? conn?.homeDir ?? '')}>
                <FolderInput size={15} />
              </button>
            </div>
            <label className="check" title={env && !env.tmux ? t('遠端未安裝 tmux') : ''}>
              <input type="checkbox" checked={useTmux} disabled={!env?.tmux} onChange={(e) => saveSettings({ agentUseTmux: e.target.checked })} />
              {t('在 tmux 中執行（斷線後代理繼續工作，可再接回）')}
            </label>
            {env && !env.tmux && (
              <div className="hint-box">
                {t('遠端沒有 tmux。')}
                <button className="link-btn" onClick={() => connId && runInNewTerminal(connId, 'sudo apt install -y tmux || sudo dnf install -y tmux', t('安裝 tmux'))}>
                  {t('以 sudo 安裝 tmux')}
                </button>
              </div>
            )}
            {env && (
              <div className="env-line">
                {env.os || t('未知系統')} ・ Node {env.node ? env.node.replace(/^.*\(/, '').replace(')', '') || t('有') : t('未安裝')}
              </div>
            )}
          </div>

          {agents.map((a) => {
            const path = env?.agents[a.id]
            const status = !env ? 'detecting' : path ? 'ok' : 'missing'
            return (
              <div key={a.id} className={`agent-card ${status}`}>
                <div className="agent-head">
                  <Bot size={16} />
                  <span className="agent-name">{a.name}</span>
                  <span className={`chip ${status}`}>{status === 'detecting' ? t('偵測中…') : status === 'ok' ? t('已安裝') : t('未安裝')}</span>
                  <span className="spacer" />
                  {!a.builtin && (
                    <button className="icon-btn" title={t('移除')} onClick={() => void removeCustom(a)}>
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
                {path && <div className="agent-path" title={path}>{path}</div>}
                {a.description && !path && <div className="agent-desc">{t(a.description)}</div>}
                <div className="agent-args">
                  <input
                    value={args[a.id] ?? ''}
                    placeholder={t('額外參數（選填）')}
                    onChange={(e) => setArgs((x) => ({ ...x, [a.id]: e.target.value }))}
                    onKeyDown={(e) => e.key === 'Enter' && start(a)}
                    spellCheck={false}
                  />
                </div>
                {a.argPresets && (
                  <div className="presets">
                    {a.argPresets.map((p) => (
                      <button key={p.args} className={`chip-btn ${args[a.id] === p.args ? 'on' : ''}`} onClick={() => setArgs((x) => ({ ...x, [a.id]: x[a.id] === p.args ? '' : p.args }))}>
                        {t(p.label)}
                      </button>
                    ))}
                  </div>
                )}
                <div className="agent-actions">
                  <button className="btn btn-sm btn-primary" onClick={() => start(a)} disabled={status === 'missing'} title={t('在 {v} 啟動', { v: posix.basename(cwd) || cwd })}>
                    <Play size={13} /> {t('啟動')}
                  </button>
                  {a.install && (
                    <button className="btn btn-sm" onClick={(e) => actionMenu(e, a, 'install')}>
                      <Download size={13} /> {t('安裝')} <ChevronDown size={12} />
                    </button>
                  )}
                  {a.login && (
                    <button className="btn btn-sm" onClick={(e) => actionMenu(e, a, 'login')}>
                      <LogIn size={13} /> {t('登入')} <ChevronDown size={12} />
                    </button>
                  )}
                  {a.docsUrl && (
                    <button className="icon-btn" title={t('官方文件')} onClick={() => api.app.openExternal(a.docsUrl!)}>
                      <BookOpen size={14} />
                    </button>
                  )}
                </div>
              </div>
            )
          })}

          <div className="section">
            <div className="section-title">
              {t('tmux 工作階段')}
              <span className="spacer" />
              <button className="icon-btn" title={t('重新整理')} onClick={() => void refreshSessions()}>
                <RefreshCw size={13} />
              </button>
            </div>
            {sessions.length === 0 && <div className="muted small">{t('目前沒有 tmux 工作階段。')}</div>}
            {sessions.map((s) => (
              <div key={s.name} className="tmux-row">
                <span className={`status-dot ${s.attached ? 'connected' : 'idle'}`} title={s.attached ? t('有終端機接著') : t('背景執行中')} />
                <span className="tmux-name" title={t('建立於 {v}', { v: new Date(s.created).toLocaleString(getLang()) })}>
                  {s.name}
                </span>
                <span className="muted small">{t('{windows} 視窗', { windows: s.windows })}</span>
                <span className="spacer" />
                <button className="btn btn-sm" onClick={() => attach(s)}>
                  {t('接回')}
                </button>
                <button className="icon-btn danger" title={t('結束')} onClick={() => void kill(s)}>
                  <Unplug size={13} />
                </button>
              </div>
            ))}
            <div className="muted small tip">{t('提示：在 tmux 中可用 Shift+拖曳 選取文字；滑鼠滾輪可捲動歷史輸出。')}</div>
          </div>
        </div>
      )}
      {menu}
    </div>
  )
}
