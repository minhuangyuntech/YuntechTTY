import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Fingerprint, KeyRound, ShieldCheck } from 'lucide-react'
import { formatMode } from '@shared/shell'
import type { PromptRequest } from '@shared/types'
import { respondPrompt, useStore, type DialogReq } from '../store'
import { t } from '@shared/i18n'

/** 主程序發出的請求：主機金鑰、密碼、2FA、確認 */
export function PromptHost(): React.JSX.Element | null {
  const req = useStore((s) => s.prompts[0])
  if (!req) return null
  return <PromptModal key={req.id} req={req} />
}

function PromptModal({ req }: { req: PromptRequest }): React.JSX.Element {
  const [value, setValue] = useState('')
  const [remember, setRemember] = useState(false)
  const [answers, setAnswers] = useState<string[]>(req.kind === 'kbdint' ? req.prompts.map(() => '') : [])
  const cancel = (): void => respondPrompt(req.id, req.kind === 'hostkey' ? 'reject' : req.kind === 'confirm' ? false : null)

  if (req.kind === 'hostkey') {
    const changed = req.status === 'changed'
    return (
      <div className="modal-backdrop top">
        <div className={`modal hostkey-modal ${changed ? 'danger' : ''}`} onKeyDown={(e) => e.key === 'Escape' && cancel()}>
          <div className="modal-head">
            <h3>
              {changed ? <AlertTriangle size={18} /> : <Fingerprint size={18} />}
              {changed ? t('警告：主機金鑰已變更！') : t('第一次連線到這台主機')}
            </h3>
          </div>
          <div className="modal-body">
            <p>
              <b>
                {req.host}:{req.port}
              </b>
              {changed
                ? t(' 的主機金鑰與先前記錄{v}不同。這可能是伺服器重灌，也可能是有人攔截連線（中間人攻擊）。請先向管理員確認新的指紋。', { v: req.source ? `（${req.source}）` : '' })
                : t(' 尚未記錄在已知主機清單中。請確認下列指紋與伺服器管理員提供的一致。')}
            </p>
            <div className="fp">
              <div className="muted small">{req.keyType}</div>
              <code>{req.fingerprint}</code>
              {changed && req.oldFingerprint && (
                <>
                  <div className="muted small" style={{ marginTop: 8 }}>
                    {t('先前記錄的指紋')}
                  </div>
                  <code className="old">{req.oldFingerprint}</code>
                </>
              )}
            </div>
          </div>
          <div className="modal-foot">
            <button className="btn" autoFocus={changed} onClick={cancel}>
              {t('取消連線')}
            </button>
            <button className="btn" onClick={() => respondPrompt(req.id, 'once')}>
              {t('僅這次連線')}
            </button>
            <button className={`btn ${changed ? 'btn-danger' : 'btn-primary'}`} autoFocus={!changed} onClick={() => respondPrompt(req.id, 'save')}>
              {changed ? t('我已確認，更新並連線') : t('信任並記住')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (req.kind === 'secret') {
    const submit = (): void => respondPrompt(req.id, { value, remember })
    return (
      <div className="modal-backdrop top">
        <div className="modal small-modal" onKeyDown={(e) => e.key === 'Escape' && cancel()}>
          <div className="modal-head">
            <h3>
              <KeyRound size={17} /> {req.title}
            </h3>
          </div>
          <div className="modal-body form">
            <div>{req.message}</div>
            {req.error && <div className="error-box">{req.error}</div>}
            <input type="password" autoFocus value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
            {req.allowRemember && (
              <label className="check">
                <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> {req.rememberLabel ?? t('記住')}
              </label>
            )}
          </div>
          <div className="modal-foot">
            <button className="btn" onClick={cancel}>
              {t('取消')}
            </button>
            <button className="btn btn-primary" onClick={submit}>
              {t('確定')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (req.kind === 'kbdint') {
    const submit = (): void => respondPrompt(req.id, answers)
    return (
      <div className="modal-backdrop top">
        <div className="modal small-modal" onKeyDown={(e) => e.key === 'Escape' && cancel()}>
          <div className="modal-head">
            <h3>
              <ShieldCheck size={17} /> {req.title}
            </h3>
          </div>
          <div className="modal-body form">
            {req.instructions && <div className="pre-wrap">{req.instructions}</div>}
            {req.prompts.map((p, i) => (
              <label key={i}>
                {p.prompt}
                <input
                  type={p.echo ? 'text' : 'password'}
                  autoFocus={i === 0}
                  value={answers[i]}
                  onChange={(e) => setAnswers((a) => a.map((x, j) => (j === i ? e.target.value : x)))}
                  onKeyDown={(e) => e.key === 'Enter' && i === req.prompts.length - 1 && submit()}
                />
              </label>
            ))}
          </div>
          <div className="modal-foot">
            <button className="btn" onClick={cancel}>
              {t('取消')}
            </button>
            <button className="btn btn-primary" onClick={submit}>
              {t('確定')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="modal-backdrop top">
      <div className="modal small-modal" onKeyDown={(e) => e.key === 'Escape' && cancel()}>
        <div className="modal-head">
          <h3>{req.title}</h3>
        </div>
        <div className="modal-body pre-wrap">{req.message}</div>
        <div className="modal-foot">
          <button className="btn" onClick={cancel}>
            {t('取消')}
          </button>
          <button className={`btn ${req.danger ? 'btn-danger' : 'btn-primary'}`} autoFocus onClick={() => respondPrompt(req.id, true)}>
            {req.okLabel ?? t('確定')}
          </button>
        </div>
      </div>
    </div>
  )
}

/** 介面自己的對話框（輸入、確認、權限、純文字） */
export function DialogHost(): React.JSX.Element | null {
  const d = useStore((s) => s.dialogs[0])
  if (!d) return null
  return <InternalDialog key={d.id} d={d} />
}

function InternalDialog({ d }: { d: DialogReq }): React.JSX.Element {
  const [value, setValue] = useState(d.kind === 'input' ? (d.value ?? '') : '')
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (d.kind === 'input' && d.value && inputRef.current) {
      const dot = d.value.lastIndexOf('.')
      inputRef.current.setSelectionRange(0, dot > 0 ? dot : d.value.length)
    }
  }, [d])

  if (d.kind === 'input') {
    const ok = (): void => d.resolve(value.trim() || (d.password ? value : '') || null)
    return (
      <div className="modal-backdrop">
        <div className="modal small-modal" onKeyDown={(e) => e.key === 'Escape' && d.resolve(null)}>
          <div className="modal-head">
            <h3>{d.title}</h3>
          </div>
          <div className="modal-body form">
            {d.label && <div className="muted">{d.label}</div>}
            <input
              ref={inputRef}
              autoFocus
              type={d.password ? 'password' : 'text'}
              value={value}
              placeholder={d.placeholder}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && ok()}
              spellCheck={false}
            />
          </div>
          <div className="modal-foot">
            <button className="btn" onClick={() => d.resolve(null)}>
              {t('取消')}
            </button>
            <button className="btn btn-primary" onClick={ok}>
              {d.okLabel ?? t('確定')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (d.kind === 'confirm') {
    return (
      <div className="modal-backdrop">
        <div className="modal small-modal" onKeyDown={(e) => e.key === 'Escape' && d.resolve(false)}>
          <div className="modal-head">
            <h3>
              {d.danger && <AlertTriangle size={17} className="danger-icon" />} {d.title}
            </h3>
          </div>
          <div className="modal-body pre-wrap">{d.message}</div>
          <div className="modal-foot">
            <button className="btn" onClick={() => d.resolve(false)}>
              {t('取消')}
            </button>
            <button className={`btn ${d.danger ? 'btn-danger' : 'btn-primary'}`} autoFocus onClick={() => d.resolve(true)}>
              {d.okLabel ?? t('確定')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (d.kind === 'chmod') return <ChmodDialog d={d} />

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && d.resolve(null)}>
      <div className="modal text-modal" onKeyDown={(e) => e.key === 'Escape' && d.resolve(null)}>
        <div className="modal-head">
          <h3>{d.title}</h3>
        </div>
        <pre className="modal-body text-out">{d.text}</pre>
        <div className="modal-foot">
          <button className="btn btn-primary" autoFocus onClick={() => d.resolve(null)}>
            {t('關閉')}
          </button>
        </div>
      </div>
    </div>
  )
}

function ChmodDialog({ d }: { d: Extract<DialogReq, { kind: 'chmod' }> }): React.JSX.Element {
  const [mode, setMode] = useState(d.mode & 0o7777)
  const [text, setText] = useState((d.mode & 0o7777).toString(8).padStart(3, '0'))
  const [recursive, setRecursive] = useState(false)
  const [owner, setOwner] = useState(d.owner ?? '')
  const who = [t('擁有者'), t('群組'), t('其他')]
  const what = [t('讀'), t('寫'), t('執行')]
  const toggle = (bit: number): void => {
    const m = mode ^ bit
    setMode(m)
    setText(m.toString(8).padStart(3, '0'))
  }
  return (
    <div className="modal-backdrop">
      <div className="modal small-modal" onKeyDown={(e) => e.key === 'Escape' && d.resolve(null)}>
        <div className="modal-head">
          <h3>{t('權限與擁有者')}</h3>
        </div>
        <div className="modal-body form">
          <div className="muted small">{d.path}</div>
          <table className="perm-table">
            <thead>
              <tr>
                <th />
                {what.map((w) => (
                  <th key={w}>{w}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {who.map((w, i) => (
                <tr key={w}>
                  <td>{w}</td>
                  {[4, 2, 1].map((b) => {
                    const bit = b << ((2 - i) * 3)
                    return (
                      <td key={b}>
                        <input type="checkbox" checked={!!(mode & bit)} onChange={() => toggle(bit)} />
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row2">
            <label className="grow">
              {t('八進位')}
              <input
                value={text}
                onChange={(e) => {
                  setText(e.target.value)
                  const n = parseInt(e.target.value, 8)
                  if (!isNaN(n) && /^[0-7]{3,4}$/.test(e.target.value)) setMode(n)
                }}
              />
            </label>
            <label className="grow">
              {t('顯示')}
              <input readOnly value={formatMode(mode, d.isDir ? 'dir' : 'file')} />
            </label>
          </div>
          <label>
            {t('擁有者（user 或 user:group，變更需 sudo）')}
            <input value={owner} onChange={(e) => setOwner(e.target.value)} spellCheck={false} />
          </label>
          {d.isDir && (
            <label className="check">
              <input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} /> {t('套用到資料夾內所有檔案（-R）')}
            </label>
          )}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={() => d.resolve(null)}>
            {t('取消')}
          </button>
          <button className="btn btn-primary" onClick={() => d.resolve({ mode, recursive, owner: owner.trim() || undefined })}>
            {t('套用')}
          </button>
        </div>
      </div>
    </div>
  )
}
