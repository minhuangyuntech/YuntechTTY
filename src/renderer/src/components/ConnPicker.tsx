import { connLabel, setFocusConn, useStore } from '../store'
import { t } from '@shared/i18n'

/** 側邊面板頂端的「目前連線」選擇器 */
export function ConnPicker(): React.JSX.Element | null {
  const conns = useStore((s) => s.conns)
  const focus = useStore((s) => s.focusConnId)
  const list = Object.values(conns)
  if (list.length === 0) return null
  const cur = focus ? conns[focus] : undefined
  return (
    <div className="conn-picker">
      <span className={`status-dot ${cur?.status ?? 'disconnected'}`} />
      <select value={focus ?? ''} onChange={(e) => setFocusConn(e.target.value || null)}>
        {!cur && <option value="">{t('（選擇連線）')}</option>}
        {list.map((c) => (
          <option key={c.id} value={c.id}>
            {c.title} — {connLabel(c)}
            {c.status !== 'connected' ? t('（未連線）') : ''}
          </option>
        ))}
      </select>
    </div>
  )
}
