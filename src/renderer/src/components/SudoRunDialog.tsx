import { useEffect, useRef, useState } from 'react'
import { Play, ShieldAlert, Square, X } from 'lucide-react'
import { looksSensitive } from '@shared/text'
import { api, connLabel, toastError, uid, useStore } from '../store'
import { t } from '@shared/i18n'

const PRESETS = [
  'apt update',
  'apt list --upgradable',
  'systemctl --failed',
  'journalctl -n 100 --no-pager',
  'ss -tlnp',
  'du -sh /var/log/* | sort -h | tail'
]

function loadHistory(): string[] {
  try {
    return JSON.parse(localStorage.getItem('yt.sudoHistory') || '[]') as string[]
  } catch {
    return []
  }
}

/** 以 sudo 執行單一指令並即時顯示輸出 */
export function SudoRunDialog(): React.JSX.Element | null {
  const connId = useStore((s) => s.sudoRunConn)
  const conn = useStore((s) => (s.sudoRunConn ? s.conns[s.sudoRunConn] : undefined))
  const [cmd, setCmd] = useState('')
  const [out, setOut] = useState<{ t: 'o' | 'e' | 'i'; s: string }[]>([])
  const [runId, setRunId] = useState<string | null>(null)
  const [history, setHistory] = useState<string[]>(loadHistory)
  const outRef = useRef<HTMLPreElement>(null)

  useEffect(() => {
    return api.sudo.onRun((ev) => {
      if (ev.runId !== runIdRef.current) return
      if (ev.type === 'stdout') setOut((o) => [...o, { t: 'o', s: ev.data ?? '' }])
      else if (ev.type === 'stderr') setOut((o) => [...o, { t: 'e', s: ev.data ?? '' }])
      else if (ev.type === 'exit') {
        setOut((o) => [...o, { t: 'i', s: t('\n[結束代碼 {code}]\n', { code: ev.code }) }])
        setRunId(null)
      } else if (ev.type === 'error') {
        setOut((o) => [...o, { t: 'e', s: t('\n[錯誤] {data}\n', { data: ev.data }) }])
        setRunId(null)
      }
    })
  }, [])
  const runIdRef = useRef<string | null>(null)
  runIdRef.current = runId

  useEffect(() => {
    outRef.current?.scrollTo(0, outRef.current.scrollHeight)
  }, [out])

  if (!connId) return null
  const close = (): void => {
    if (runId) void api.sudo.cancel(runId)
    useStore.setState({ sudoRunConn: null })
  }

  const run = (): void => {
    const c = cmd.trim()
    if (!c || runId) return
    const id = uid()
    setRunId(id)
    runIdRef.current = id
    setOut((o) => [...o, { t: 'i', s: `${o.length ? '\n' : ''}# ${c}\n` }])
    // 隱私：含密碼或金鑰的指令不寫入歷史紀錄（歷史存在本機、未加密）
    if (!looksSensitive(c)) {
      const h = [c, ...history.filter((x) => x !== c)].slice(0, 30)
      setHistory(h)
      try {
        localStorage.setItem('yt.sudoHistory', JSON.stringify(h))
      } catch {
        /* ignore */
      }
    }
    api.sudo.run(connId, id, c).catch((e) => {
      if (!String(e).includes('CANCELED')) toastError(e, t('sudo 執行失敗'))
      setRunId(null)
    })
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !runId && close()}>
      <div className="modal sudo-modal">
        <div className="modal-head">
          <h3>
            <ShieldAlert size={16} className="warn-icon" /> {t('以 sudo 執行指令')} <span className="muted small">— {connLabel(conn)}</span>
          </h3>
          <button className="icon-btn" onClick={close}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="sudo-input">
            <span className="prompt-sign">#</span>
            <input
              autoFocus
              value={cmd}
              list="yt-sudo-history"
              placeholder={t('例：systemctl restart nginx')}
              onChange={(e) => setCmd(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && run()}
              spellCheck={false}
            />
            <datalist id="yt-sudo-history">
              {history.map((h) => (
                <option key={h} value={h} />
              ))}
            </datalist>
            {runId ? (
              <button className="btn btn-danger" onClick={() => api.sudo.cancel(runId)}>
                <Square size={13} /> {t('中止')}
              </button>
            ) : (
              <button className="btn btn-primary" onClick={run} disabled={!cmd.trim()}>
                <Play size={13} /> {t('執行')}
              </button>
            )}
          </div>
          <div className="presets">
            {PRESETS.map((p) => (
              <button key={p} className="chip-btn" onClick={() => setCmd(p)}>
                {p}
              </button>
            ))}
          </div>
          <pre className="sudo-out" ref={outRef}>
            {out.length === 0 && <span className="muted">{t('輸出會顯示在這裡。指令以 sudo sh -c 執行，需要互動輸入的程式（如 vim、top）請改用 root shell 分頁。')}</span>}
            {out.map((x, i) => (
              <span key={i} className={x.t === 'e' ? 'stderr' : x.t === 'i' ? 'info' : ''}>
                {x.s}
              </span>
            ))}
          </pre>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={() => setOut([])}>
            {t('清除輸出')}
          </button>
          <button className="btn" onClick={close}>
            {t('關閉')}
          </button>
        </div>
      </div>
    </div>
  )
}
