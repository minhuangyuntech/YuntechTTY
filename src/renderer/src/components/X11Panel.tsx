import { useEffect, useState } from 'react'
import { CheckCircle2, CircleMinus, Monitor, Play, Plus, Power, Square, Stethoscope, X, XCircle } from 'lucide-react'
import type { ConnInfo, Profile, X11App, X11Check, X11Defaults, X11Settings } from '@shared/types'
import type { TerminalTab } from '../store'
import { errorMessage } from '@shared/shell'
import { api, openTerminal, profileOf, refreshProfiles, saveSettings, toast, toastError, uid, updateTerm, useStore } from '../store'
import { t } from '@shared/i18n'

const strip = (e: unknown): string => errorMessage(e).replace(/^\[\w+\]\s*/, '')

function platformHint(platform: string): string {
  if (platform === 'win32')
    return t('Windows 需要另外安裝 X 伺服器：VcXsrv（免費，winget install marha.VcXsrv）、X410 或 Xming。用 XLaunch 啟動時選「Multiple windows」；若測試出現 Authorization 錯誤，請勾選「Disable access control」。')
  if (platform === 'darwin') return t('macOS 需要 XQuartz（brew install --cask xquartz），第一次安裝後需登出再登入。')
  return t('Linux 桌面已內建 X 伺服器（Wayland 桌面會透過 XWayland），通常不需設定。')
}

/** 設定 → X11 轉送：本機 X 顯示、Xauthority、自動啟動與測試 */
export function X11SettingsSection(): React.JSX.Element {
  const x11 = useStore((s) => s.settings.x11)
  const [def, setDef] = useState<X11Defaults | null>(null)
  const [busy, setBusy] = useState<'probe' | 'start' | null>(null)
  const [res, setRes] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    api.x11.defaults().then(setDef).catch(() => undefined)
  }, [])

  const set = (patch: Partial<X11Settings>): void => void saveSettings({ x11: { ...x11, ...patch } })

  const probe = async (): Promise<void> => {
    setBusy('probe')
    setRes(null)
    try {
      const r = await api.x11.probe()
      setRes({ ok: r.ok, text: r.message })
    } catch (e) {
      setRes({ ok: false, text: strip(e) })
    } finally {
      setBusy(null)
    }
  }

  const start = async (): Promise<void> => {
    setBusy('start')
    setRes(null)
    try {
      const r = await api.x11.start()
      setRes({ ok: r.probe.ok, text: (r.started ? t('已啟動 {started}。', { started: r.started }) : t('X 伺服器已在執行。')) + r.probe.message })
    } catch (e) {
      setRes({ ok: false, text: strip(e) })
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <h4>{t('X11 轉送（在本機顯示遠端圖形程式）')}</h4>
      <div className="row2">
        <label className="grow">
          {t('本機 X 顯示')}
          <input value={x11.display} placeholder={def ? t('自動：{display}', { display: def.display }) : ''} onChange={(e) => set({ display: e.target.value })} spellCheck={false} />
        </label>
        <label className="grow">
          {t('Xauthority 檔案（選填）')}
          <input value={x11.xauthority} placeholder={def?.xauthority ?? ''} onChange={(e) => set({ xauthority: e.target.value })} spellCheck={false} />
        </label>
      </div>
      {def && def.platform !== 'linux' && (
        <label className="check">
          <input type="checkbox" checked={x11.autoStart} onChange={(e) => set({ autoStart: e.target.checked })} />
          {t('遠端程式要顯示時，自動啟動本機 X 伺服器{v}', { v: def.server ? t('（已找到 {server}）', { server: def.server }) : t('（尚未找到 VcXsrv／Xming／XQuartz）') })}
        </label>
      )}
      <div className="btn-row">
        <button className="btn btn-sm" onClick={() => void probe()} disabled={!!busy}>
          <Monitor size={13} /> {busy === 'probe' ? t('測試中…') : t('測試本機 X 伺服器')}
        </button>
        {def?.server && (
          <button className="btn btn-sm" onClick={() => void start()} disabled={!!busy}>
            <Power size={13} /> {busy === 'start' ? t('啟動中…') : t('啟動 {server}', { server: def.server })}
          </button>
        )}
      </div>
      {res && (
        <div className={`probe-result ${res.ok ? 'ok' : 'err'}`} role="status">
          {res.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
          <span>{res.text}</span>
        </div>
      )}
      <span className="muted small">
        {t('{v} 在連線設定的「進階設定」勾選「X11 轉送」後，終端機中執行的圖形程式會顯示在本機；也可以在「工具 → X11 圖形程式」直接啟動。只對信任的主機啟用：遠端程式可以讀取本機畫面與鍵盤輸入。', { v: def ? platformHint(def.platform) : '' })}
      </span>
    </>
  )
}

function appStatus(a: X11App): { text: string; cls: string } {
  if (a.status === 'starting') return { text: t('啟動中'), cls: '' }
  if (a.status === 'running') return { text: t('執行中{v}', { v: a.pid ? `・PID ${a.pid}` : '' }), cls: 'ok' }
  if (a.status === 'error') return { text: t('失敗'), cls: 'err' }
  return { text: a.signal ? t('已結束（{signal}）', { signal: a.signal }) : t('已結束（結束碼 {v}）', { v: a.code ?? '?' }), cls: a.code === 0 || a.signal === 'TERM' ? '' : 'err' }
}

function CheckIcon({ ok }: { ok: boolean | null }): React.JSX.Element {
  if (ok === true) return <CheckCircle2 size={14} className="ok" />
  if (ok === false) return <XCircle size={14} className="err" />
  return <CircleMinus size={14} className="muted" />
}

/** 工具面板：X11 狀態、啟動遠端圖形程式、診斷 */
export function X11Section({ conn, profile }: { conn: ConnInfo; profile?: Profile }): React.JSX.Element {
  const apps = useStore((s) => s.x11Apps)
  const mine = apps.filter((a) => a.connId === conn.id)
  const [cmd, setCmd] = useState('')
  const [busy, setBusy] = useState(false)
  const [checks, setChecks] = useState<X11Check[] | null>(null)
  const [diagBusy, setDiagBusy] = useState(false)
  const x = conn.x11

  useEffect(() => setChecks(null), [conn.id])

  const launch = async (c?: string): Promise<void> => {
    const command = (c ?? cmd).trim()
    if (!command) return
    setBusy(true)
    try {
      const a = await api.x11.launch(conn.id, uid(), command)
      if (a.status === 'error') toast(a.output || t('啟動失敗'), 'error')
      else if (!c) setCmd('')
    } catch (e) {
      toastError(e, t('啟動失敗'))
    } finally {
      setBusy(false)
    }
  }

  const toggle = async (on: boolean): Promise<void> => {
    try {
      await api.x11.setEnabled(conn.id, on)
      if (profile) {
        await api.profiles.save({ ...profile, x11: on })
        await refreshProfiles()
      }
      toast(on ? t('已啟用 X11 轉送：之後新開的終端機分頁才會有 DISPLAY，已開啟的分頁請改開新分頁（Ctrl+Shift+T）') : t('已關閉終端機的 X11 轉送'), 'success')
    } catch (e) {
      toastError(e)
    }
  }

  const diagnose = async (): Promise<void> => {
    setDiagBusy(true)
    setChecks(null)
    try {
      setChecks(await api.x11.diagnose(conn.id))
    } catch (e) {
      toastError(e, t('診斷失敗'))
    } finally {
      setDiagBusy(false)
    }
  }

  return (
    <div className="section x11-section">
      <div className="section-title">
        <Monitor size={14} /> {t('X11 圖形程式')}
      </div>
      <label className="check small">
        <input type="checkbox" checked={!!x?.enabled} onChange={(e) => void toggle(e.target.checked)} />
        {t('終端機開啟 X11 轉送（新開的分頁生效，並記在連線設定）')}
      </label>
      <div className="muted small">
        {t('本機顯示 {v}・目前視窗連線 {v2}{v3}', { v: x?.display ?? '—', v2: x?.active ?? 0, v3: x?.rejected ? t('・已拒絕 {rejected} 個可疑連線', { rejected: x.rejected }) : '' })}
      </div>
      {x?.lastError && <div className="warn-box small">{x.lastError}</div>}
      <div className="input-btn">
        <input
          value={cmd}
          placeholder={t('要執行的圖形程式，例如 gedit、rstudio、matlab')}
          onChange={(e) => setCmd(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void launch()}
          spellCheck={false}
        />
        <button className="btn" onClick={() => void launch()} disabled={busy || !cmd.trim()}>
          <Play size={14} /> {t('啟動')}
        </button>
      </div>
      <div className="btn-row">
        <button className="btn btn-sm" onClick={() => void launch('xeyes')} disabled={busy} title={t('測試用小程式（套件 x11-apps）')}>
          xeyes
        </button>
        <button className="btn btn-sm" onClick={() => void launch('xclock')} disabled={busy} title={t('測試用小程式（套件 x11-apps）')}>
          xclock
        </button>
        <span className="spacer" />
        <button className="btn btn-sm" onClick={() => void diagnose()} disabled={diagBusy}>
          <Stethoscope size={13} /> {diagBusy ? t('診斷中…') : t('診斷')}
        </button>
      </div>
      {checks && (
        <ul className="x11-checks">
          {checks.map((c, i) => (
            <li key={i}>
              <CheckIcon ok={c.ok} />
              <div>
                <b>{c.label}</b>
                <div className="muted small pre">{c.detail}</div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {mine.map((a) => {
        const st = appStatus(a)
        const live = a.status === 'running' || a.status === 'starting'
        const tail = a.output.trim().split('\n').slice(-6).join('\n')
        return (
          <div key={a.id} className="x11-app">
            <div className="x11-app-head">
              <code title={a.command}>{a.command}</code>
              <span className={`chip ${st.cls}`}>{st.text}</span>
              <span className="spacer" />
              {live ? (
                <button className="icon-btn" title={t('停止程式')} onClick={() => void api.x11.stop(a.id).catch(toastError)}>
                  <Square size={13} />
                </button>
              ) : (
                <button className="icon-btn" title={t('從清單移除')} onClick={() => void api.x11.dismiss(a.id)}>
                  <X size={13} />
                </button>
              )}
            </div>
            {tail && <pre className="x11-app-out">{tail}</pre>}
          </div>
        )
      })}
      <div className="muted small tip">{t('程式會顯示在本機的 X 伺服器上。沒有出現視窗時，先按「診斷」檢查本機 X 伺服器與遠端 sshd 設定。')}</div>
    </div>
  )
}

/** 啟用連線的 X11（同時記到連線設定） */
async function enableX11(connId: string): Promise<void> {
  const c = useStore.getState().conns[connId]
  await api.x11.setEnabled(connId, true)
  const p = c ? profileOf(c.profileId) : undefined
  if (p && !p.x11) {
    await api.profiles.save({ ...p, x11: true })
    await refreshProfiles()
  }
}

/** 終端機中出現「Can't open display」時，在分頁上方說明原因並提供處理方式 */
export function X11NoticeBar({ tab }: { tab: TerminalTab }): React.JSX.Element | null {
  const conn = useStore((s) => s.conns[tab.connId])
  if (!tab.notice || tab.status !== 'open') return null
  const x = conn?.x11
  const close = (): void => updateTerm(tab.id, { notice: null })
  const newTab = (): void => {
    close()
    openTerminal(tab.connId)
  }
  const tools = (): void => {
    close()
    useStore.setState({ panel: 'tools', focusConnId: tab.connId })
  }
  let text: string
  let actions: React.JSX.Element
  if (tab.notice === 'x11-fail') {
    text = t('這個分頁有 X11 轉送，但程式仍無法開啟畫面。sudo -i、su 與先前建立的 tmux 工作階段不會帶入 DISPLAY；也可能是本機 X 伺服器沒有在執行。')
    actions = (
      <button className="btn btn-sm btn-primary" onClick={tools}>
        <Stethoscope size={13} /> {t('診斷 X11')}
      </button>
    )
  } else if (x?.refused) {
    text = t('伺服器拒絕 X11 轉送（sshd 未開啟 X11Forwarding 或沒有 xauth），所以這個分頁沒有 DISPLAY。')
    actions = (
      <button className="btn btn-sm btn-primary" onClick={tools}>
        <Stethoscope size={13} /> {t('診斷 X11')}
      </button>
    )
  } else if (x?.enabled) {
    text = t('這個分頁是在啟用 X11 轉送之前開啟的，所以沒有 DISPLAY。新開的分頁就能顯示圖形程式。')
    actions = (
      <button className="btn btn-sm btn-primary" onClick={newTab}>
        <Plus size={13} /> {t('開新的終端機分頁')}
      </button>
    )
  } else {
    text = t('這條連線的終端機沒有開啟 X11 轉送，所以沒有 DISPLAY，圖形程式無法顯示在本機。')
    actions = (
      <button
        className="btn btn-sm btn-primary"
        onClick={() =>
          void enableX11(tab.connId)
            .then(newTab)
            .catch(toastError)
        }
      >
        <Monitor size={13} /> {t('啟用 X11 並開新分頁')}
      </button>
    )
  }
  if (tab.root && tab.notice === 'x11-off') text += t(' root shell（sudo -i）也不會帶入 DISPLAY，新分頁會以一般使用者身分開啟。')
  return (
    <div className="prompt-bar x11-notice">
      <Monitor size={15} />
      <span>{text}</span>
      {actions}
      <span className="spacer" />
      <button className="icon-btn" title={t('關閉')} onClick={close}>
        <X size={14} />
      </button>
    </div>
  )
}
