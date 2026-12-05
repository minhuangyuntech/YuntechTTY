import { useMemo, useState } from 'react'
import { Copy, FileInput, Pencil, Play, Plug, PlugZap, Plus, Server, ShieldAlert, SquareTerminal, Trash2, Unplug } from 'lucide-react'
import type { Profile } from '@shared/types'
import {
  api,
  connect,
  dialogs,
  disconnect,
  openRootShell,
  openTerminal,
  quickConnect,
  refreshProfiles,
  toast,
  toastError,
  useStore
} from '../store'
import { useContextMenu } from './ContextMenu'
import { t } from '@shared/i18n'

export function openProfileEditor(profile?: Profile, preset?: Partial<Profile>): void {
  useStore.setState({ profileEditor: { open: true, profile, preset } })
}

export function SessionsPanel(): React.JSX.Element {
  const profiles = useStore((s) => s.profiles)
  const conns = useStore((s) => s.conns)
  const [q, setQ] = useState('')
  const [quick, setQuick] = useState('')
  const { menu, open } = useContextMenu()

  const list = useMemo(() => {
    const k = q.trim().toLowerCase()
    const filtered = profiles.filter(
      (p) => !k || p.name.toLowerCase().includes(k) || p.host.toLowerCase().includes(k) || p.username.toLowerCase().includes(k)
    )
    const groups = new Map<string, Profile[]>()
    for (const p of filtered.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'))) {
      const g = p.group || ''
      groups.set(g, [...(groups.get(g) ?? []), p])
    }
    return [...groups.entries()].sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)))
  }, [profiles, q])

  const connsOf = (pid: string) => Object.values(conns).filter((c) => c.profileId === pid)

  const remove = async (p: Profile): Promise<void> => {
    const ok = await dialogs.confirm({ title: t('刪除連線設定'), message: t('確定要刪除「{name}」？已儲存的密碼也會一併刪除。', { name: p.name }), danger: true, okLabel: t('刪除') })
    if (!ok) return
    await api.profiles.remove(p.id)
    await refreshProfiles()
  }

  const duplicate = async (p: Profile): Promise<void> => {
    const { id: _id, hasPassword: _a, hasPassphrase: _b, hasSudoPassword: _c, createdAt: _d, lastUsedAt: _e, ...rest } = p
    await api.profiles.save({ ...rest, name: p.name + t('（複本）') })
    await refreshProfiles()
  }

  const importConfig = async (): Promise<void> => {
    try {
      const r = await api.profiles.importSshConfig()
      await refreshProfiles()
      toast(r.added ? t('已從 ~/.ssh/config 匯入 {added} 筆連線', { added: r.added }) : t('沒有新的主機可匯入（略過 {skipped} 筆已存在）', { skipped: r.skipped }), r.added ? 'success' : 'info')
    } catch (e) {
      toastError(e, t('匯入失敗'))
    }
  }

  const rowMenu = (e: React.MouseEvent, p: Profile): void => {
    e.preventDefault()
    const live = connsOf(p.id).filter((c) => c.status === 'connected')
    open(e, [
      { label: live.length ? t('開新終端機') : t('連線'), icon: <Play size={14} />, onClick: () => void connect(p.id) },
      { label: t('另開一條新連線'), icon: <PlugZap size={14} />, onClick: () => void connect(p.id, { newConnection: true }) },
      ...(live.length
        ? [
            { label: t('開啟 root shell（sudo -i）'), icon: <ShieldAlert size={14} />, onClick: () => openRootShell(live[0].id) },
            { label: t('中斷連線'), icon: <Unplug size={14} />, onClick: () => live.forEach((c) => void disconnect(c.id)) }
          ]
        : []),
      { type: 'sep' as const },
      { label: t('編輯…'), icon: <Pencil size={14} />, onClick: () => openProfileEditor(p) },
      { label: t('複製設定'), icon: <Copy size={14} />, onClick: () => void duplicate(p) },
      { label: t('刪除'), icon: <Trash2 size={14} />, danger: true, onClick: () => void remove(p) }
    ])
  }

  return (
    <div className="panel sessions-panel">
      <div className="panel-header">
        <span className="panel-title">{t('連線')}</span>
        <span className="spacer" />
        <button className="icon-btn" title={t('從 ~/.ssh/config 匯入')} onClick={() => void importConfig()}>
          <FileInput size={15} />
        </button>
        <button className="icon-btn" title={t('新增連線（Ctrl+Shift+N）')} onClick={() => openProfileEditor()}>
          <Plus size={16} />
        </button>
      </div>
      <div className="quick-connect">
        <input
          value={quick}
          placeholder={t('快速連線：user@host:22')}
          onChange={(e) => setQuick(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && quick.trim()) {
              void quickConnect(quick)
              setQuick('')
            }
          }}
          spellCheck={false}
        />
      </div>
      {profiles.length > 6 && (
        <div className="search-box">
          <input value={q} placeholder={t('搜尋連線…')} onChange={(e) => setQ(e.target.value)} />
        </div>
      )}
      <div className="profile-list">
        {profiles.length === 0 && (
          <div className="empty">
            {t('還沒有連線設定。')}
            <br />
            <button className="btn btn-primary" style={{ marginTop: 10 }} onClick={() => openProfileEditor()}>
              <Plus size={14} /> {t('新增連線')}
            </button>
          </div>
        )}
        {list.map(([group, items]) => (
          <div key={group || '_'}>
            {group && <div className="group-label">{group}</div>}
            {items.map((p) => {
              const cs = connsOf(p.id)
              const st = cs.find((c) => c.status === 'connected') ? 'connected' : cs.find((c) => c.status === 'connecting') ? 'connecting' : cs.length ? cs[0].status : 'none'
              return (
                <div
                  key={p.id}
                  className="profile-row"
                  onDoubleClick={() => void connect(p.id)}
                  onContextMenu={(e) => rowMenu(e, p)}
                  title={t('雙擊連線，右鍵更多選項')}
                >
                  <span className="p-color" style={{ background: p.color || 'transparent' }} />
                  <Server size={15} className="p-icon" />
                  <div className="p-text">
                    <div className="p-name">
                      {p.name}
                      {st !== 'none' && <span className={`status-dot ${st}`} title={st} />}
                    </div>
                    <div className="p-sub">
                      {p.username}@{p.host}
                      {p.port !== 22 ? `:${p.port}` : ''}
                      {p.jumpProfileId ? t(' ・ 經跳板') : ''}
                    </div>
                  </div>
                  <div className="p-actions">
                    {st === 'connected' ? (
                      <button className="icon-btn" title={t('開新終端機')} onClick={() => openTerminal(cs.find((c) => c.status === 'connected')!.id)}>
                        <SquareTerminal size={14} />
                      </button>
                    ) : (
                      <button className="icon-btn" title={t('連線')} onClick={() => void connect(p.id)} disabled={st === 'connecting'}>
                        <Plug size={14} />
                      </button>
                    )}
                    <button className="icon-btn" title={t('編輯')} onClick={() => openProfileEditor(p)}>
                      <Pencil size={14} />
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        ))}
      </div>
      {menu}
    </div>
  )
}
