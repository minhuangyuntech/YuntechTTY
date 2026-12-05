import { useEffect, useState } from 'react'
import { FolderOpen, X } from 'lucide-react'
import type { AuthMethod, ProfileInput } from '@shared/types'
import { api, connect, refreshProfiles, toast, toastError, useStore } from '../store'
import { t } from '@shared/i18n'

const COLORS = ['', '#2dd4bf', '#60a5fa', '#a78bfa', '#f472b6', '#f59e0b', '#ef4444', '#22c55e']

export function ProfileDialog(): React.JSX.Element | null {
  const { open, profile, preset } = useStore((s) => s.profileEditor)
  const profiles = useStore((s) => s.profiles)
  const encryptionAvailable = useStore((s) => s.encryptionAvailable)
  const [f, setF] = useState<ProfileInput>({ name: '', host: '', port: 22, username: '', auth: 'auto' })
  const [password, setPassword] = useState('')
  const [clearPw, setClearPw] = useState(false)
  const [passphrase, setPassphrase] = useState('')
  const [sudoPw, setSudoPw] = useState('')
  const [advanced, setAdvanced] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    const p = profile ?? preset
    setF({
      id: profile?.id,
      name: p?.name ?? '',
      host: p?.host ?? '',
      port: p?.port ?? 22,
      username: p?.username ?? '',
      auth: p?.auth ?? 'auto',
      keyPath: p?.keyPath,
      sudoUseLoginPassword: p?.sudoUseLoginPassword ?? true,
      remoteDir: p?.remoteDir,
      startupCommand: p?.startupCommand,
      color: p?.color,
      keepaliveSec: p?.keepaliveSec,
      jumpProfileId: p?.jumpProfileId,
      group: p?.group,
      forwards: p?.forwards
    })
    setPassword('')
    setPassphrase('')
    setSudoPw('')
    setClearPw(false)
    setAdvanced(false)
  }, [open, profile, preset])

  if (!open) return null
  const close = (): void => useStore.setState({ profileEditor: { open: false } })
  const upd = (patch: Partial<ProfileInput>): void => setF((x) => ({ ...x, ...patch }))

  const save = async (andConnect: boolean): Promise<void> => {
    if (!f.host.trim() || !f.username.trim()) return toast(t('請填寫主機與使用者名稱'), 'warn')
    setBusy(true)
    try {
      const input: ProfileInput = {
        ...f,
        name: f.name.trim() || `${f.username}@${f.host}`,
        password: clearPw ? null : password || undefined,
        passphrase: passphrase || undefined,
        sudoPassword: sudoPw || undefined
      }
      const saved = await api.profiles.save(input)
      await refreshProfiles()
      // 已連線的工作階段立即套用 X11 設定（之後新開的分頁生效）
      for (const c of Object.values(useStore.getState().conns))
        if (c.profileId === saved.id && c.status === 'connected' && !!c.x11?.enabled !== !!saved.x11)
          await api.x11.setEnabled(c.id, !!saved.x11).catch(() => undefined)
      close()
      if (andConnect) void connect(saved.id)
    } catch (e) {
      toastError(e, t('儲存失敗'))
    } finally {
      setBusy(false)
    }
  }

  const auth = f.auth
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal profile-modal" onKeyDown={(e) => e.key === 'Escape' && close()}>
        <div className="modal-head">
          <h3>{profile ? t('編輯連線') : t('新增連線')}</h3>
          <button className="icon-btn" onClick={close}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body form">
          <div className="row2">
            <label className="grow">
              {t('主機')}
              <input autoFocus value={f.host} placeholder={t('example.yuntech.edu.tw 或 IP')} onChange={(e) => upd({ host: e.target.value })} spellCheck={false} />
            </label>
            <label className="port">
              {t('連接埠')}
              <input type="number" value={f.port} onChange={(e) => upd({ port: Number(e.target.value) })} />
            </label>
          </div>
          <div className="row2">
            <label className="grow">
              {t('使用者')}
              <input value={f.username} onChange={(e) => upd({ username: e.target.value })} spellCheck={false} />
            </label>
            <label className="grow">
              {t('名稱（選填）')}
              <input value={f.name} placeholder={f.username && f.host ? `${f.username}@${f.host}` : ''} onChange={(e) => upd({ name: e.target.value })} />
            </label>
          </div>
          <label>
            {t('驗證方式')}
            <select value={auth} onChange={(e) => upd({ auth: e.target.value as AuthMethod })}>
              <option value="auto">{t('自動（SSH Agent → ~/.ssh 預設金鑰 → 密碼）')}</option>
              <option value="password">{t('密碼')}</option>
              <option value="key">{t('私鑰檔')}</option>
              <option value="agent">SSH Agent／Pageant</option>
            </select>
          </label>
          {(auth === 'password' || auth === 'auto') && (
            <label>
              {t('密碼{v}', { v: profile?.hasPassword ? t('（已儲存，留空則不變）') : t('（選填，留空會在連線時詢問）') })}
              <input type="password" value={password} disabled={clearPw} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
              {profile?.hasPassword && (
                <span className="check">
                  <input type="checkbox" checked={clearPw} onChange={(e) => setClearPw(e.target.checked)} /> {t('清除已儲存的密碼')}
                </span>
              )}
            </label>
          )}
          {(auth === 'key' || auth === 'auto') && (
            <label>
              {t('私鑰檔{v}', { v: auth === 'auto' ? t('（選填）') : '' })}
              <div className="input-btn">
                <input value={f.keyPath ?? ''} placeholder={t('~/.ssh/id_ed25519（PuTTY .ppk v3 需先轉換）')} onChange={(e) => upd({ keyPath: e.target.value || undefined })} spellCheck={false} />
                <button
                  className="btn"
                  onClick={async () => {
                    const p = await api.profiles.pickKeyFile()
                    if (p) upd({ keyPath: p })
                  }}
                >
                  <FolderOpen size={14} /> {t('瀏覽')}
                </button>
              </div>
            </label>
          )}
          {(auth === 'key' || (auth === 'auto' && f.keyPath)) && (
            <label>
              {t('私鑰密碼片語{v}', { v: profile?.hasPassphrase ? t('（已儲存）') : t('（選填）') })}
              <input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} autoComplete="new-password" />
            </label>
          )}
          <div className="color-row">
            <span>{t('顏色標籤')}</span>
            {COLORS.map((c) => (
              <button
                key={c || 'none'}
                className={`swatch ${(f.color ?? '') === c ? 'on' : ''}`}
                style={{ background: c || 'transparent' }}
                title={c ? c : t('無')}
                onClick={() => upd({ color: c || undefined })}
              />
            ))}
          </div>
          <button className="link-btn" onClick={() => setAdvanced((v) => !v)}>
            {advanced ? t('▾ 隱藏進階設定') : t('▸ 進階設定（sudo、跳板主機、X11、啟動指令…）')}
          </button>
          {advanced && (
            <>
              <label className="check">
                <input type="checkbox" checked={f.sudoUseLoginPassword ?? true} onChange={(e) => upd({ sudoUseLoginPassword: e.target.checked })} />
                {t('sudo 時先自動嘗試登入密碼')}
              </label>
              <label>
                {t('sudo 密碼{v}', { v: profile?.hasSudoPassword ? t('（已儲存）') : t('（選填，與登入密碼不同時才需要）') })}
                <input type="password" value={sudoPw} onChange={(e) => setSudoPw(e.target.value)} autoComplete="new-password" />
              </label>
              <label>
                {t('跳板主機（ProxyJump）')}
                <select value={f.jumpProfileId ?? ''} onChange={(e) => upd({ jumpProfileId: e.target.value || undefined })}>
                  <option value="">{t('（不使用）')}</option>
                  {profiles
                    .filter((p) => p.id !== f.id)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </label>
              <label className="check">
                <input type="checkbox" checked={!!f.x11} onChange={(e) => upd({ x11: e.target.checked || undefined })} />
                {t('X11 轉送：終端機中執行的圖形程式（gedit、MATLAB、RStudio…）顯示在本機')}
              </label>
              {f.x11 && (
                <div className="muted small">
                  {t('需要本機 X 伺服器（Windows：VcXsrv、macOS：XQuartz），可在「設定 → X11 轉送」測試。只對信任的主機啟用：遠端程式可以讀取本機畫面與鍵盤輸入。')}
                </div>
              )}
              <label>
                {t('預設遠端目錄')}
                <input value={f.remoteDir ?? ''} placeholder={t('（家目錄）')} onChange={(e) => upd({ remoteDir: e.target.value || undefined })} spellCheck={false} />
              </label>
              <label>
                {t('開啟終端機後自動執行')}
                <input value={f.startupCommand ?? ''} placeholder={t('例：cd /srv/app && source .venv/bin/activate')} onChange={(e) => upd({ startupCommand: e.target.value || undefined })} spellCheck={false} />
              </label>
              <div className="row2">
                <label className="grow">
                  {t('群組')}
                  <input value={f.group ?? ''} placeholder={t('例：實驗室、正式機')} onChange={(e) => upd({ group: e.target.value || undefined })} />
                </label>
                <label className="port">
                  {t('保活秒數')}
                  <input type="number" value={f.keepaliveSec ?? 30} onChange={(e) => upd({ keepaliveSec: Number(e.target.value) || undefined })} />
                </label>
              </div>
            </>
          )}
          {!encryptionAvailable && <div className="warn-box">{t('此系統無法使用作業系統金鑰加密（例如 Linux 未安裝 keyring），密碼只會保留到程式關閉為止，不會寫入磁碟。')}</div>}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={close}>
            {t('取消')}
          </button>
          <button className="btn" onClick={() => void save(false)} disabled={busy}>
            {t('儲存')}
          </button>
          <button className="btn btn-primary" onClick={() => void save(true)} disabled={busy}>
            {t('儲存並連線')}
          </button>
        </div>
      </div>
    </div>
  )
}
