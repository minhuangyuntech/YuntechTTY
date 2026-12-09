import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUp,
  Bot,
  CornerDownRight,
  Download,
  Eye,
  EyeOff,
  File,
  FilePlus,
  Folder,
  FolderPlus,
  FolderUp,
  Home,
  Link2,
  RefreshCw,
  ShieldAlert,
  SquareTerminal,
  Trash2,
  Upload,
  X
} from 'lucide-react'
import { errorCode, formatMode, formatSize, posix } from '@shared/shell'
import type { FileEntry } from '@shared/types'
import {
  api,
  appendToComposer,
  dialogs,
  openRemoteFile,
  openTerminalHere,
  saveSettings,
  setFilesCwd,
  showPanel,
  toast,
  toastError,
  useStore
} from '../store'
import { ConnPicker } from './ConnPicker'
import { useContextMenu, type MenuItem } from './ContextMenu'
import { getLang, t as tt } from '@shared/i18n'

function isDirLike(e: FileEntry): boolean {
  return e.type === 'dir' || (e.type === 'link' && e.linkTarget === 'dir')
}

function fmtTime(ms: number): string {
  if (!ms) return ''
  const d = new Date(ms)
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  if (d.getFullYear() === now.getFullYear()) return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`
}

export function FilesPanel(): React.JSX.Element {
  const connId = useStore((s) => s.focusConnId)
  const conn = useStore((s) => (s.focusConnId ? s.conns[s.focusConnId] : undefined))
  const cwd = useStore((s) => (s.focusConnId ? s.filesCwd[s.focusConnId] : undefined)) ?? conn?.homeDir ?? '/'
  const showHidden = useStore((s) => s.settings.showHiddenFiles)
  const transfers = useStore((s) => s.transfers)
  const [entries, setEntries] = useState<FileEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sudo, setSudo] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<string | null>(null)
  const [pathInput, setPathInput] = useState(cwd)
  const [dragOver, setDragOver] = useState<string | null>(null)
  const { menu, open: openMenu } = useContextMenu()
  const listRef = useRef<HTMLDivElement>(null)
  const connected = conn?.status === 'connected'

  const load = useCallback(
    async (dir: string, asSudo = sudo) => {
      if (!connId || !connected) return
      setLoading(true)
      setError(null)
      try {
        const list = await api.fs.list(connId, dir, asSudo)
        setEntries(list)
        setSelected(new Set())
      } catch (e) {
        const code = errorCode(e)
        const msg = String((e as Error).message).replace(/^.*?\[\w+\]\s*/, '')
        setEntries([])
        setError(code === 'EACCES' && !asSudo ? tt('{msg}。可開啟上方盾牌圖示（root 瀏覽模式）以 sudo 檢視。', { msg }) : msg)
      } finally {
        setLoading(false)
      }
    },
    [connId, connected, sudo]
  )

  useEffect(() => {
    setPathInput(cwd)
    void load(cwd)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connId, cwd, connected, sudo])

  const go = (dir: string): void => {
    if (!connId) return
    setFilesCwd(connId, posix.normalize(dir))
  }
  const refresh = (): void => void load(cwd)

  const visible = useMemo(() => entries.filter((e) => showHidden || !e.name.startsWith('.')), [entries, showHidden])
  const sel = visible.filter((e) => selected.has(e.path))

  /** 先試一般權限；權限不足時詢問改用 sudo */
  const withSudoFallback = async (label: string, op: (useSudo: boolean) => Promise<unknown>, okMsg?: string): Promise<void> => {
    try {
      await op(sudo)
      if (okMsg) toast(okMsg, 'success')
    } catch (e) {
      if (errorCode(e) === 'EACCES' && !sudo) {
        const ok = await dialogs.confirm({ title: tt('權限不足'), message: tt('{label}需要較高權限，要改用 sudo 執行嗎？', { label }), okLabel: tt('以 sudo 執行') })
        if (ok) {
          try {
            await op(true)
            if (okMsg) toast(okMsg, 'success')
          } catch (e2) {
            toastError(e2, label + tt('失敗'))
          }
        }
      } else toastError(e, label + tt('失敗'))
    }
    refresh()
  }

  const openEntry = (e: FileEntry): void => {
    if (!connId) return
    if (isDirLike(e)) go(e.path)
    else void openRemoteFile(connId, e.path, sudo)
  }

  const newFile = async (): Promise<void> => {
    const name = await dialogs.input({ title: tt('新增檔案'), label: tt('在 {cwd} 建立檔案', { cwd }), placeholder: 'example.txt' })
    if (!name || !connId) return
    const p = posix.join(cwd, name)
    await withSudoFallback(tt('建立檔案'), (s) => api.fs.createFile(connId, p, s))
    void openRemoteFile(connId, p, sudo)
  }

  const newFolder = async (): Promise<void> => {
    const name = await dialogs.input({ title: tt('新增資料夾'), label: tt('在 {cwd} 建立資料夾', { cwd }) })
    if (!name || !connId) return
    await withSudoFallback(tt('建立資料夾'), (s) => api.fs.mkdir(connId, posix.join(cwd, name), s))
  }

  const rename = async (e: FileEntry): Promise<void> => {
    const name = await dialogs.input({ title: tt('重新命名'), label: e.path, value: e.name, okLabel: tt('重新命名') })
    if (!name || name === e.name || !connId) return
    await withSudoFallback(tt('重新命名'), (s) => api.fs.rename(connId, e.path, posix.join(posix.dirname(e.path), name), s))
  }

  const remove = async (items: FileEntry[]): Promise<void> => {
    if (!items.length || !connId) return
    const names = items.map((e) => e.name + (isDirLike(e) && e.type !== 'link' ? '/' : ''))
    const ok = await dialogs.confirm({
      title: sudo ? tt('以 sudo 刪除') : tt('刪除'),
      message: tt('確定要永久刪除以下 {length} 個項目？資料夾會連同內容一起刪除，無法復原。\n\n{v}{v2}', { length: items.length, v: names.slice(0, 12).join('\n'), v2: names.length > 12 ? '\n…' : '' }),
      danger: true,
      okLabel: tt('刪除')
    })
    if (!ok) return
    await withSudoFallback(tt('刪除'), (s) => api.fs.remove(connId, items.map((e) => e.path), s), tt('已刪除 {length} 個項目', { length: items.length }))
  }

  const chmod = async (e: FileEntry): Promise<void> => {
    if (!connId) return
    const r = await dialogs.chmod({ path: e.path, mode: e.mode, isDir: e.type === 'dir', sudo, owner: e.owner && e.group ? `${e.owner}:${e.group}` : e.owner })
    if (!r) return
    await withSudoFallback(tt('變更權限'), async (s) => {
      if (r.mode !== e.mode || r.recursive) await api.fs.chmod(connId, e.path, r.mode, { sudo: s, recursive: r.recursive })
      if (r.owner && r.owner !== (e.owner && e.group ? `${e.owner}:${e.group}` : e.owner)) await api.fs.chown(connId, e.path, r.owner, r.recursive)
    }, tt('已更新權限'))
  }

  const download = async (items: FileEntry[]): Promise<void> => {
    if (!items.length || !connId) return
    try {
      const r = await api.transfer.download(connId, items.map((e) => e.path), sudo)
      if (r?.status === 'done') toast(tt('下載完成：{label}', { label: r.label }), 'success')
      else if (r?.status === 'error') toast(tt('下載失敗：{error}', { error: r.error }), 'error')
    } catch (e) {
      toastError(e, tt('下載失敗'))
    }
  }

  const upload = async (kind: 'files' | 'folder', dir = cwd): Promise<void> => {
    if (!connId) return
    try {
      const r = await api.transfer.pickAndUpload(connId, dir, kind, sudo)
      if (r?.status === 'done') toast(tt('上傳完成：{label}', { label: r.label }), 'success')
      else if (r?.status === 'error') toast(tt('上傳失敗：{error}', { error: r.error }), 'error')
      refresh()
    } catch (e) {
      toastError(e, tt('上傳失敗'))
    }
  }

  const uploadDropped = async (files: File[], dir: string): Promise<void> => {
    if (!connId || !files.length) return
    try {
      const r = await api.transfer.uploadFiles(connId, files, dir, sudo)
      if (!r) return
      if (r.status === 'done') toast(tt('上傳完成：{label}', { label: r.label }), 'success')
      else if (r.status === 'error') toast(tt('上傳失敗：{error}', { error: r.error }), 'error')
      refresh()
    } catch (e) {
      toastError(e, tt('上傳失敗'))
    }
  }

  const copyPath = (p: string): void => {
    void api.clipboard.writeText(p)
    toast(tt('已複製路徑'), 'success')
  }

  const clickRow = (e: React.MouseEvent, entry: FileEntry): void => {
    const next = new Set(selected)
    if (e.shiftKey && anchor) {
      const a = visible.findIndex((x) => x.path === anchor)
      const b = visible.findIndex((x) => x.path === entry.path)
      const [lo, hi] = a < b ? [a, b] : [b, a]
      if (!(e.ctrlKey || e.metaKey)) next.clear()
      for (let i = lo; i <= hi; i++) next.add(visible[i].path)
    } else if (e.ctrlKey || e.metaKey) {
      if (next.has(entry.path)) next.delete(entry.path)
      else next.add(entry.path)
      setAnchor(entry.path)
    } else {
      next.clear()
      next.add(entry.path)
      setAnchor(entry.path)
    }
    setSelected(next)
  }

  const rowMenu = (e: React.MouseEvent, entry: FileEntry): void => {
    e.preventDefault()
    let items = sel
    if (!selected.has(entry.path)) {
      setSelected(new Set([entry.path]))
      setAnchor(entry.path)
      items = [entry]
    }
    const single = items.length === 1 ? items[0] : null
    const dirTarget = single && isDirLike(single) ? single.path : cwd
    const m: MenuItem[] = []
    if (single && !isDirLike(single)) {
      m.push({ label: tt('開啟（編輯器）'), onClick: () => openEntry(single) })
      m.push({ label: tt('以 sudo 開啟'), icon: <ShieldAlert size={14} />, onClick: () => connId && void openRemoteFile(connId, single.path, true) })
    }
    if (single && isDirLike(single)) m.push({ label: tt('開啟資料夾'), onClick: () => go(single.path) })
    m.push({ label: tt('下載…'), icon: <Download size={14} />, onClick: () => void download(items) })
    if (single) {
      m.push({ type: 'sep' })
      m.push({ label: tt('重新命名…'), hint: 'F2', onClick: () => void rename(single) })
      m.push({ label: tt('權限／擁有者…'), onClick: () => void chmod(single) })
      m.push({ label: tt('複製路徑'), onClick: () => copyPath(single.path) })
    }
    m.push({ label: tt('刪除{v}', { v: items.length > 1 ? tt(' {length} 個項目', { length: items.length }) : '' }), icon: <Trash2 size={14} />, danger: true, hint: 'Del', onClick: () => void remove(items) })
    m.push({ type: 'sep' })
    m.push({ label: tt('在此開啟終端機'), icon: <SquareTerminal size={14} />, onClick: () => connId && openTerminalHere(connId, dirTarget) })
    m.push({
      label: tt('在此啟動 AI 代理…'),
      icon: <Bot size={14} />,
      onClick: () => {
        if (connId) setFilesCwd(connId, dirTarget)
        showPanel('agents')
      }
    })
    m.push({
      label: tt('插入路徑到 AI 輸入框'),
      icon: <CornerDownRight size={14} />,
      onClick: () => appendToComposer(connId, items.map((x) => x.path).join(' '))
    })
    if (single && isDirLike(single)) {
      m.push({ type: 'sep' })
      m.push({ label: tt('上傳檔案到此資料夾…'), icon: <Upload size={14} />, onClick: () => void upload('files', single.path) })
    }
    openMenu(e, m)
  }

  const bgMenu = (e: React.MouseEvent): void => {
    if ((e.target as HTMLElement).closest('.file-row')) return
    e.preventDefault()
    openMenu(e, [
      { label: tt('新增檔案…'), icon: <FilePlus size={14} />, onClick: () => void newFile() },
      { label: tt('新增資料夾…'), icon: <FolderPlus size={14} />, onClick: () => void newFolder() },
      { type: 'sep' },
      { label: tt('上傳檔案…'), icon: <Upload size={14} />, onClick: () => void upload('files') },
      { label: tt('上傳資料夾…'), icon: <FolderUp size={14} />, onClick: () => void upload('folder') },
      { type: 'sep' },
      { label: tt('在此開啟終端機'), icon: <SquareTerminal size={14} />, onClick: () => connId && openTerminalHere(connId, cwd) },
      { label: tt('在此啟動 AI 代理…'), icon: <Bot size={14} />, onClick: () => showPanel('agents') },
      { label: tt('複製目前路徑'), onClick: () => copyPath(cwd) },
      { label: tt('重新整理'), icon: <RefreshCw size={14} />, onClick: refresh }
    ])
  }

  const onKey = (e: React.KeyboardEvent): void => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return
    if (e.key === 'Delete' && sel.length) void remove(sel)
    else if (e.key === 'F2' && sel.length === 1) void rename(sel[0])
    else if (e.key === 'Enter' && sel.length === 1) openEntry(sel[0])
    else if (e.key === 'Backspace') go(posix.dirname(cwd))
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      setSelected(new Set(visible.map((x) => x.path)))
    }
  }

  const onDrop = (e: React.DragEvent, dir: string): void => {
    e.preventDefault()
    e.stopPropagation()
    setDragOver(null)
    void uploadDropped(Array.from(e.dataTransfer.files), dir)
  }

  const crumbs = useMemo(() => {
    const parts = cwd.split('/').filter(Boolean)
    const out = [{ name: '/', path: '/' }]
    let acc = ''
    for (const p of parts) {
      acc += '/' + p
      out.push({ name: p, path: acc })
    }
    return out
  }, [cwd])

  const running = transfers.filter((t) => t.status === 'running')
  const recent = transfers.slice(0, 6)

  return (
    <div className="panel files-panel" onKeyDown={onKey} tabIndex={-1}>
      <div className="panel-header">
        <span className="panel-title">{tt('檔案')}</span>
        <span className="spacer" />
        <button
          className={`icon-btn ${sudo ? 'on warn' : ''}`}
          title={sudo ? tt('root 瀏覽模式（sudo）已開啟') : tt('開啟 root 瀏覽模式（以 sudo 檢視、編輯、刪除）')}
          onClick={() => setSudo((v) => !v)}
          disabled={!connected}
        >
          <ShieldAlert size={15} />
        </button>
        <button className="icon-btn" title={showHidden ? tt('隱藏 . 開頭的檔案') : tt('顯示隱藏檔')} onClick={() => saveSettings({ showHiddenFiles: !showHidden })}>
          {showHidden ? <Eye size={15} /> : <EyeOff size={15} />}
        </button>
        <button className="icon-btn" title={tt('重新整理')} onClick={refresh} disabled={!connected}>
          <RefreshCw size={15} className={loading ? 'spin' : ''} />
        </button>
      </div>
      <ConnPicker />
      {!connected ? (
        <div className="empty">{tt('先在「連線」面板連上一台主機，就能在這裡管理遠端檔案。')}</div>
      ) : (
        <>
          <div className="path-bar">
            <button className="icon-btn" title={tt('上一層（Backspace）')} onClick={() => go(posix.dirname(cwd))}>
              <ArrowUp size={15} />
            </button>
            <button className="icon-btn" title={tt('家目錄')} onClick={() => conn?.homeDir && go(conn.homeDir)}>
              <Home size={15} />
            </button>
            <input
              className="path-input"
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') go(pathInput.startsWith('/') ? pathInput : posix.join(cwd, pathInput))
                if (e.key === 'Escape') setPathInput(cwd)
              }}
              spellCheck={false}
            />
          </div>
          <div className="crumbs">
            {crumbs.map((c, i) => (
              <span key={c.path}>
                {i > 1 && <span className="crumb-sep">/</span>}
                <button className="crumb" onClick={() => go(c.path)}>
                  {c.name}
                </button>
              </span>
            ))}
          </div>
          <div className="file-actions">
            <button className="icon-btn" title={tt('上傳檔案')} onClick={() => void upload('files')}>
              <Upload size={15} />
            </button>
            <button className="icon-btn" title={tt('上傳資料夾')} onClick={() => void upload('folder')}>
              <FolderUp size={15} />
            </button>
            <button className="icon-btn" title={tt('下載選取項目')} disabled={!sel.length} onClick={() => void download(sel)}>
              <Download size={15} />
            </button>
            <span className="sep" />
            <button className="icon-btn" title={tt('新增檔案')} onClick={() => void newFile()}>
              <FilePlus size={15} />
            </button>
            <button className="icon-btn" title={tt('新增資料夾')} onClick={() => void newFolder()}>
              <FolderPlus size={15} />
            </button>
            <button className="icon-btn danger" title={tt('刪除選取項目（Del）')} disabled={!sel.length} onClick={() => void remove(sel)}>
              <Trash2 size={15} />
            </button>
            <span className="sep" />
            <button className="icon-btn" title={tt('在此開啟終端機')} onClick={() => connId && openTerminalHere(connId, cwd)}>
              <SquareTerminal size={15} />
            </button>
            <button className="icon-btn" title={tt('在此啟動 AI 代理')} onClick={() => showPanel('agents')}>
              <Bot size={15} />
            </button>
            {sudo && <span className="badge badge-root">sudo</span>}
          </div>
          <div
            ref={listRef}
            className={`file-list ${dragOver === cwd ? 'drag' : ''}`}
            onContextMenu={bgMenu}
            onClick={(e) => {
              if (!(e.target as HTMLElement).closest('.file-row')) setSelected(new Set())
            }}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('Files')) {
                e.preventDefault()
                setDragOver(cwd)
              }
            }}
            onDragLeave={(e) => {
              if (e.currentTarget === e.target) setDragOver(null)
            }}
            onDrop={(e) => onDrop(e, cwd)}
          >
            {error && <div className="error-box">{error}</div>}
            {!error && !loading && visible.length === 0 && <div className="empty">{tt('（空資料夾，可拖放檔案到這裡上傳）')}</div>}
            {visible.map((e) => (
              <div
                key={e.path}
                className={`file-row ${selected.has(e.path) ? 'sel' : ''} ${dragOver === e.path ? 'drag' : ''}`}
                onClick={(ev) => clickRow(ev, e)}
                onDoubleClick={() => openEntry(e)}
                onContextMenu={(ev) => rowMenu(ev, e)}
                title={`${formatMode(e.mode, e.type === 'link' ? 'link' : isDirLike(e) ? 'dir' : 'file')}  ${e.owner ?? ''}${e.group ? ':' + e.group : ''}\n${new Date(e.mtime).toLocaleString(getLang())}`}
                onDragOver={(ev) => {
                  if (isDirLike(e) && ev.dataTransfer.types.includes('Files')) {
                    ev.preventDefault()
                    ev.stopPropagation()
                    setDragOver(e.path)
                  }
                }}
                onDrop={(ev) => isDirLike(e) && onDrop(ev, e.path)}
              >
                <span className={`ficon ${isDirLike(e) ? 'dir' : ''}`}>
                  {isDirLike(e) ? <Folder size={15} /> : <File size={15} />}
                  {e.type === 'link' && <Link2 size={9} className="link-mark" />}
                </span>
                <span className={`fname ${e.name.startsWith('.') ? 'hidden' : ''} ${e.linkTarget === 'broken' ? 'broken' : ''}`}>{e.name}</span>
                <span className="fsize">{isDirLike(e) ? '' : formatSize(e.size)}</span>
                <span className="ftime">{fmtTime(e.mtime)}</span>
              </div>
            ))}
          </div>
          <div className="files-footer">
            {tt('{length} 個項目{v}', { length: visible.length, v: sel.length ? tt('，已選取 {length}', { length: sel.length }) : '' })}
            {running.length > 0 && <span className="spin-text"> {tt('・ 傳輸中 {length}', { length: running.length })}</span>}
          </div>
          {recent.length > 0 && (
            <div className="transfers">
              {recent.map((t) => (
                <div key={t.id} className={`transfer ${t.status}`}>
                  <span className="t-icon">{t.direction === 'upload' ? <Upload size={12} /> : <Download size={12} />}</span>
                  <span className="t-label" title={t.error ?? t.label}>
                    {t.label}
                    {t.files > 1 && ` (${t.filesDone}/${t.files})`}
                  </span>
                  {t.status === 'running' ? (
                    <>
                      <span className="t-bar">
                        <span style={{ width: `${t.total ? Math.round((t.bytes / t.total) * 100) : 0}%` }} />
                      </span>
                      <button className="icon-btn" title={tt('取消（目前檔案傳完後停止）')} onClick={() => api.transfer.cancel(t.id)}>
                        <X size={12} />
                      </button>
                    </>
                  ) : (
                    <span className="t-status">{t.status === 'done' ? formatSize(t.total) : t.status === 'canceled' ? tt('已取消') : tt('失敗')}</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {menu}
    </div>
  )
}
