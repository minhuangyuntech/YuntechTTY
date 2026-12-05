import { useEffect, useState } from 'react'
import { ExternalLink, Info, KeyRound, Play, Plus, Save, ShieldAlert, Square, TerminalSquare, Trash2 } from 'lucide-react'
import type { PortForwardSpec } from '@shared/types'
import { api, dialogs, openRootShell, profileOf, refreshProfiles, toast, toastError, uid, useStore } from '../store'
import { ConnPicker } from './ConnPicker'
import { X11Section } from './X11Panel'
import { t } from '@shared/i18n'

export function ToolsPanel(): React.JSX.Element {
  const connId = useStore((s) => s.focusConnId)
  const conn = useStore((s) => (s.focusConnId ? s.conns[s.focusConnId] : undefined))
  const forwards = useStore((s) => s.forwards)
  useStore((s) => s.profiles)
  const [sudoInfo, setSudoInfo] = useState<{ available: boolean; passwordless: boolean } | null>(null)
  const [lp, setLp] = useState('')
  const [rh, setRh] = useState('127.0.0.1')
  const [rp, setRp] = useState('')
  const [persist, setPersist] = useState(false)
  const connected = conn?.status === 'connected'
  const profile = conn ? profileOf(conn.profileId) : undefined

  useEffect(() => {
    setSudoInfo(null)
    if (connId && connected) api.sudo.status(connId).then(setSudoInfo).catch(() => setSudoInfo(null))
  }, [connId, connected])

  const mine = forwards.filter((f) => f.connId === connId)
  const saved = (profile?.forwards ?? []).filter((s) => !mine.some((m) => m.id === s.id))

  const setSudoPw = async (): Promise<void> => {
    if (!connId) return
    const pw = await dialogs.input({ title: t('設定 sudo 密碼'), label: t('{username}@{host} 的 sudo 密碼（僅保存在記憶體，斷線即清除）', { username: conn?.username, host: conn?.host }), password: true })
    if (pw === null) return
    await api.sudo.setPassword(connId, pw)
    toast(t('已設定 sudo 密碼'), 'success')
  }

  const addForward = async (spec?: PortForwardSpec): Promise<void> => {
    if (!connId) return
    const s: PortForwardSpec = spec ?? {
      id: uid(),
      localPort: Number(lp),
      remoteHost: rh.trim() || '127.0.0.1',
      remotePort: Number(rp || lp),
      autoStart: persist
    }
    if (!s.localPort || !s.remotePort || s.localPort > 65535 || s.remotePort > 65535) return toast(t('請輸入正確的連接埠'), 'warn')
    try {
      await api.fwd.add(connId, s)
      toast(t('已轉送 localhost:{localPort} → {remoteHost}:{remotePort}', { localPort: s.localPort, remoteHost: s.remoteHost, remotePort: s.remotePort }), 'success')
      if (!spec && persist && profile) {
        await api.profiles.save({ ...profile, forwards: [...(profile.forwards ?? []), s] })
        await refreshProfiles()
      }
      if (!spec) {
        setLp('')
        setRp('')
      }
    } catch (e) {
      toastError(e, t('轉送失敗'))
    }
  }

  const removeSaved = async (id: string): Promise<void> => {
    if (!profile) return
    await api.profiles.save({ ...profile, forwards: (profile.forwards ?? []).filter((f) => f.id !== id) })
    await refreshProfiles()
  }

  const serverInfo = async (): Promise<void> => {
    if (!connId) return
    try {
      const r = await api.exec(
        connId,
        t('echo "== 系統 =="; (. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME"); uname -srm; echo; echo "== 運作時間 =="; uptime; echo; echo "== 記憶體 =="; free -h 2>/dev/null; echo; echo "== 磁碟 =="; df -h -x tmpfs -x devtmpfs 2>/dev/null | head -20; echo; echo "== GPU =="; (nvidia-smi --query-gpu=name,memory.used,memory.total,utilization.gpu --format=csv 2>/dev/null || echo "（無 nvidia-smi）")'),
        20000
      )
      void dialogs.text(t('伺服器資訊 — {host}', { host: conn?.host }), r.stdout + (r.stderr ? '\n' + r.stderr : ''))
    } catch (e) {
      toastError(e)
    }
  }

  return (
    <div className="panel tools-panel">
      <div className="panel-header">
        <span className="panel-title">{t('工具')}</span>
      </div>
      <ConnPicker />
      {!connected ? (
        <div className="empty">{t('連線後可使用 sudo 工具、連接埠轉送與 X11 圖形程式。')}</div>
      ) : (
        <div className="panel-scroll">
          <div className="section">
            <div className="section-title">
              <ShieldAlert size={14} /> sudo／root
            </div>
            <div className="muted small">
              {sudoInfo === null
                ? t('檢查 sudo 中…')
                : !sudoInfo.available
                  ? t('遠端沒有 sudo 指令')
                  : sudoInfo.passwordless
                    ? t('此帳號可免密碼使用 sudo')
                    : conn?.sudoCached
                      ? t('sudo 密碼已快取（本次連線）')
                      : t('sudo 需要密碼（第一次使用時會詢問，或自動嘗試登入密碼）')}
            </div>
            <div className="btn-col">
              <button className="btn btn-primary" onClick={() => connId && openRootShell(connId)}>
                <TerminalSquare size={14} /> {t('開啟 root shell（sudo -i）')}
              </button>
              <button className="btn" onClick={() => useStore.setState({ sudoRunConn: connId })}>
                <Play size={14} /> {t('以 sudo 執行指令…')}
              </button>
              <div className="btn-row">
                <button className="btn btn-sm" onClick={() => void setSudoPw()}>
                  <KeyRound size={13} /> {t('設定 sudo 密碼')}
                </button>
                <button className="btn btn-sm" disabled={!conn?.sudoCached} onClick={() => connId && api.sudo.setPassword(connId, null).then(() => toast(t('已清除 sudo 密碼快取'), 'success'))}>
                  {t('清除快取')}
                </button>
              </div>
            </div>
            <div className="muted small tip">{t('在「檔案」面板開啟盾牌圖示即可用 root 身分瀏覽、編輯、刪除檔案。')}</div>
          </div>

          <div className="section">
            <div className="section-title">{t('連接埠轉送（本機 → 遠端）')}</div>
            {mine.map((f) => (
              <div key={f.id} className="fwd-row">
                <span className={`status-dot ${f.status === 'listening' ? 'connected' : 'error'}`} title={f.error ?? f.status} />
                <span className="fwd-text">
                  :{f.localPort} → {f.remoteHost}:{f.remotePort}
                  {f.label && <span className="muted small"> {f.label}</span>}
                  {f.connections > 0 && <span className="muted small"> {t('・ {connections} 條連線', { connections: f.connections })}</span>}
                </span>
                <span className="spacer" />
                <button className="icon-btn" title={t('在瀏覽器開啟')} onClick={() => api.app.openExternal(`http://localhost:${f.localPort}`)}>
                  <ExternalLink size={13} />
                </button>
                <button className="icon-btn" title={t('停止')} onClick={() => connId && api.fwd.remove(connId, f.id)}>
                  <Square size={13} />
                </button>
              </div>
            ))}
            {saved.map((f) => (
              <div key={f.id} className="fwd-row saved">
                <span className="status-dot idle" />
                <span className="fwd-text">
                  :{f.localPort} → {f.remoteHost}:{f.remotePort} <span className="muted small">{t('（已儲存）')}</span>
                </span>
                <span className="spacer" />
                <button className="icon-btn" title={t('啟動')} onClick={() => void addForward(f)}>
                  <Play size={13} />
                </button>
                <button className="icon-btn" title={t('從設定移除')} onClick={() => void removeSaved(f.id)}>
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
            <div className="fwd-form">
              <input placeholder={t('本機埠')} value={lp} onChange={(e) => setLp(e.target.value.replace(/\D/g, ''))} />
              <span>→</span>
              <input className="host" placeholder={t('遠端主機')} value={rh} onChange={(e) => setRh(e.target.value)} />
              <span>:</span>
              <input placeholder={t('遠端埠')} value={rp} onChange={(e) => setRp(e.target.value.replace(/\D/g, ''))} onKeyDown={(e) => e.key === 'Enter' && void addForward()} />
              <button className="icon-btn" title={t('新增轉送')} onClick={() => void addForward()}>
                <Plus size={15} />
              </button>
            </div>
            <label className="check small">
              <input type="checkbox" checked={persist} onChange={(e) => setPersist(e.target.checked)} />
              <Save size={12} /> {t('儲存到連線設定，下次連線自動啟動')}
            </label>
            <div className="muted small tip">{t('例：遠端開發伺服器在 3000 埠，填「3000 → 127.0.0.1 : 3000」後即可在本機瀏覽器開啟 http://localhost:3000。')}</div>
          </div>

          {conn && <X11Section conn={conn} profile={profile} />}

          <div className="section">
            <button className="btn" onClick={() => void serverInfo()}>
              <Info size={14} /> {t('伺服器資訊（系統、記憶體、磁碟、GPU）')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
