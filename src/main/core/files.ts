import { randomBytes } from 'node:crypto'
import type { SFTPWrapper, Stats } from 'ssh2'
import { posix, shq } from '@shared/shell'
import type { FileEntry, FileReadResult, FileType } from '@shared/types'
import type { SshConnection } from './connection'
import { decodeText, encodeText } from './encoding'
import { YtError, toYtError } from './errors'
import { t as tt } from '@shared/i18n'

const S_IFMT = 0o170000
const S_IFDIR = 0o040000
const S_IFREG = 0o100000
const S_IFLNK = 0o120000

export const MAX_EDIT_BYTES = 20 * 1024 * 1024

function typeOfMode(mode: number): FileType {
  const t = mode & S_IFMT
  if (t === S_IFDIR) return 'dir'
  if (t === S_IFREG) return 'file'
  if (t === S_IFLNK) return 'link'
  return 'other'
}

function sftpCall<T>(fn: (cb: (err: Error | null | undefined, r?: T) => void) => void, ctx?: string): Promise<T> {
  return new Promise((resolve, reject) =>
    fn((err, r) => (err ? reject(toYtError(err, ctx)) : resolve(r as T)))
  )
}

export function sftpStat(s: SFTPWrapper, p: string): Promise<Stats> {
  return sftpCall<Stats>((cb) => s.stat(p, cb as never))
}

export async function exists(s: SFTPWrapper, p: string): Promise<boolean> {
  try {
    await sftpCall<Stats>((cb) => s.lstat(p, cb as never))
    return true
  } catch {
    return false
  }
}

function sortEntries(list: FileEntry[]): FileEntry[] {
  const isDir = (e: FileEntry): boolean => e.type === 'dir' || (e.type === 'link' && e.linkTarget === 'dir')
  return list.sort((a, b) => {
    const d = Number(isDir(b)) - Number(isDir(a))
    if (d) return d
    return a.name.localeCompare(b.name, 'zh-Hant', { numeric: true, sensitivity: 'base' })
  })
}

export async function listDir(conn: SshConnection, dir: string): Promise<FileEntry[]> {
  const s = await conn.sftp()
  const items = await sftpCall<{ filename: string; longname: string; attrs: Stats }[]>(
    (cb) => s.readdir(dir, cb as never),
    tt('無法讀取 {dir}', { dir })
  )
  const entries = await Promise.all(
    items
      .filter((it) => it.filename !== '.' && it.filename !== '..')
      .map(async (it): Promise<FileEntry> => {
        const full = posix.join(dir, it.filename)
        const parts = it.longname.split(/\s+/)
        const e: FileEntry = {
          name: it.filename,
          path: full,
          type: typeOfMode(it.attrs.mode),
          size: Number(it.attrs.size) || 0,
          mtime: (it.attrs.mtime || 0) * 1000,
          mode: it.attrs.mode & 0o7777,
          owner: parts.length > 4 ? parts[2] : undefined,
          group: parts.length > 4 ? parts[3] : undefined
        }
        if (e.type === 'link') {
          try {
            const st = await sftpStat(s, full)
            e.linkTarget = typeOfMode(st.mode) === 'dir' ? 'dir' : 'file'
          } catch {
            e.linkTarget = 'broken'
          }
        }
        return e
      })
  )
  return sortEntries(entries)
}

/** 以 sudo 列目錄（需 GNU find），用於 root 瀏覽模式 */
export async function listDirSudo(conn: SshConnection, dir: string): Promise<FileEntry[]> {
  const r = await conn.sudoExec(
    `find ${shq(dir)} -mindepth 1 -maxdepth 1 -printf '%y\\t%s\\t%T@\\t%m\\t%u\\t%g\\t%Y\\t%f\\0'`,
    { timeoutMs: 30000, maxBytes: 50 * 1024 * 1024 }
  )
  if (r.code !== 0) {
    if (/No such file/i.test(r.stderrText)) throw new YtError('ENOENT', tt('{dir} 不存在', { dir }))
    if (/printf/i.test(r.stderrText)) throw new YtError('UNSUPPORTED', tt('遠端 find 不支援 -printf（需要 GNU findutils）'))
    throw new YtError('ERROR', r.stderrText.trim() || tt('無法列出 {dir}', { dir }))
  }
  const out: FileEntry[] = []
  for (const rec of r.stdout.toString('utf8').split('\0')) {
    if (!rec) continue
    const f = rec.split('\t')
    if (f.length < 8) continue
    const name = f.slice(7).join('\t')
    const t = f[0]
    const type: FileType = t === 'd' ? 'dir' : t === 'f' ? 'file' : t === 'l' ? 'link' : 'other'
    const e: FileEntry = {
      name,
      path: posix.join(dir, name),
      type,
      size: Number(f[1]) || 0,
      mtime: Math.round(parseFloat(f[2]) * 1000) || 0,
      mode: parseInt(f[3], 8) || 0,
      owner: f[4],
      group: f[5]
    }
    if (type === 'link') e.linkTarget = f[6] === 'd' ? 'dir' : f[6] === 'N' || f[6] === 'L' ? 'broken' : 'file'
    out.push(e)
  }
  return sortEntries(out)
}

export async function statEntry(conn: SshConnection, p: string): Promise<FileEntry> {
  const s = await conn.sftp()
  const st = await sftpStat(s, p)
  return {
    name: posix.basename(p),
    path: p,
    type: typeOfMode(st.mode),
    size: Number(st.size) || 0,
    mtime: (st.mtime || 0) * 1000,
    mode: st.mode & 0o7777
  }
}

export async function readTextFile(
  conn: SshConnection,
  p: string,
  opts: { sudo?: boolean; fallbackEncoding?: string; force?: boolean } = {}
): Promise<FileReadResult> {
  let buf: Buffer
  let mtime = Date.now()
  if (opts.sudo) {
    const r = await conn.sudoExec(`cat -- ${shq(p)}`, { timeoutMs: 60000, maxBytes: MAX_EDIT_BYTES })
    if (r.code !== 0) {
      if (/No such file/i.test(r.stderrText)) throw new YtError('ENOENT', tt('{p} 不存在', { p }))
      if (/Is a directory/i.test(r.stderrText)) throw new YtError('EISDIR', tt('{p} 是目錄', { p }))
      throw new YtError('ERROR', r.stderrText.trim() || tt('讀取失敗'))
    }
    buf = r.stdout
  } else {
    const s = await conn.sftp()
    const st = await sftpStat(s, p)
    if (typeOfMode(st.mode) === 'dir') throw new YtError('EISDIR', tt('{p} 是目錄', { p }))
    if (st.size > MAX_EDIT_BYTES && !opts.force)
      throw new YtError('TOO_LARGE', tt('檔案太大（{Math} MB），請改用下載', { Math: Math.round(st.size / 1048576) }))
    mtime = (st.mtime || 0) * 1000
    buf = await sftpCall<Buffer>((cb) => s.readFile(p, cb as never), tt('讀取 {posix} 失敗', { posix: posix.basename(p) }))
  }
  try {
    const { text, encoding } = decodeText(buf, opts.fallbackEncoding)
    return { content: text, encoding, size: buf.length, mtime, sudo: !!opts.sudo }
  } catch (e) {
    if ((e as { code?: string }).code === 'BINARY')
      throw new YtError('BINARY', tt('這看起來是二進位檔，無法以文字編輯器開啟，請改用下載'))
    throw e
  }
}

function tmpName(): string {
  return `/tmp/.yuntechtty-${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`
}

export async function writeBuffer(conn: SshConnection, p: string, buf: Buffer, sudo = false, mode?: number): Promise<void> {
  const s = await conn.sftp()
  if (!sudo) {
    const opts = mode === undefined ? undefined : { mode }
    await sftpCall<void>((cb) => (opts ? s.writeFile(p, buf, opts as never, cb as never) : s.writeFile(p, buf, cb as never)), tt('寫入 {posix} 失敗', { posix: posix.basename(p) }))
    return
  }
  // sudo：先以一般身分寫到 /tmp，再以 root 用 cat 覆寫目標（保留目標檔原本的擁有者與權限）
  const tmp = tmpName()
  // wx = O_CREAT|O_EXCL：檔案已存在（例如被他人搶先建立或換成符號連結）就失敗，不會寫進別人的檔案
  await sftpCall<void>((cb) => s.writeFile(tmp, buf, { mode: 0o600, flag: 'wx' } as never, cb as never), tt('寫入暫存檔失敗'))
  try {
    const r = await conn.sudoExec(`cat -- ${shq(tmp)} > ${shq(p)}`, { timeoutMs: 60000 })
    if (r.code !== 0) throw new YtError('ERROR', r.stderrText.trim() || tt('以 sudo 寫入失敗'))
  } finally {
    await sftpCall<void>((cb) => s.unlink(tmp, cb as never)).catch(() => undefined)
  }
}

export async function writeTextFile(
  conn: SshConnection,
  p: string,
  content: string,
  encoding: string,
  sudo = false
): Promise<{ mtime: number; size: number }> {
  const buf = encodeText(content, encoding)
  await writeBuffer(conn, p, buf, sudo)
  let mtime = Date.now()
  try {
    if (!sudo) mtime = (await statEntry(conn, p)).mtime
  } catch {
    /* ignore */
  }
  return { mtime, size: buf.length }
}

async function runChecked(conn: SshConnection, cmd: string, sudo: boolean, ctx: string): Promise<void> {
  if (sudo) {
    const r = await conn.sudoExec(cmd, { timeoutMs: 120000 })
    if (r.code !== 0) throw toYtError(new Error(r.stderrText.trim() || `exit ${r.code}`), ctx)
    return
  }
  const r = await conn.execText(cmd, 120000)
  if (r.code !== 0) throw toYtError(new Error(r.stderr.trim() || `exit ${r.code}`), ctx)
}

export async function makeDir(conn: SshConnection, p: string, sudo = false): Promise<void> {
  if (sudo) return runChecked(conn, `mkdir -p -- ${shq(p)}`, true, tt('建立資料夾失敗'))
  const s = await conn.sftp()
  if (await exists(s, p)) throw new YtError('EEXIST', tt('{posix} 已經存在', { posix: posix.basename(p) }))
  await sftpCall<void>((cb) => s.mkdir(p, cb as never), tt('建立資料夾失敗'))
}

export async function createFile(conn: SshConnection, p: string, sudo = false): Promise<void> {
  if (sudo) return runChecked(conn, `set -C; : > ${shq(p)}`, true, tt('建立檔案失敗'))
  const s = await conn.sftp()
  if (await exists(s, p)) throw new YtError('EEXIST', tt('{posix} 已經存在', { posix: posix.basename(p) }))
  await sftpCall<void>((cb) => s.writeFile(p, Buffer.alloc(0), cb as never), tt('建立檔案失敗'))
}

export async function renamePath(conn: SshConnection, from: string, to: string, sudo = false): Promise<void> {
  if (sudo) return runChecked(conn, `mv -n -- ${shq(from)} ${shq(to)}`, true, tt('重新命名失敗'))
  const s = await conn.sftp()
  if (await exists(s, to)) throw new YtError('EEXIST', tt('{posix} 已經存在', { posix: posix.basename(to) }))
  await sftpCall<void>((cb) => s.rename(from, to, cb as never), tt('重新命名失敗'))
}

const PROTECTED = new Set([
  '/', '/bin', '/boot', '/dev', '/etc', '/home', '/lib', '/lib32', '/lib64', '/opt', '/proc', '/root',
  '/run', '/sbin', '/srv', '/sys', '/tmp', '/usr', '/var', '/mnt', '/media', '/snap'
])

/** 刪除（可遞迴）。拒絕刪除系統根目錄與家目錄本身，避免誤刪。 */
export async function removePaths(conn: SshConnection, paths: string[], sudo = false): Promise<void> {
  if (!paths.length) return
  for (const raw of paths) {
    const p = posix.normalize(raw)
    if (!p.startsWith('/') || PROTECTED.has(p) || p === conn.homeDir)
      throw new YtError('PROTECTED', tt('為了安全，不允許刪除 {p}', { p }))
  }
  const cmd = `rm -rf -- ${paths.map((p) => shq(posix.normalize(p))).join(' ')}`
  await runChecked(conn, cmd, sudo, tt('刪除失敗'))
}

export async function chmodPath(
  conn: SshConnection,
  p: string,
  mode: number,
  opts: { sudo?: boolean; recursive?: boolean } = {}
): Promise<void> {
  const m = (mode & 0o7777).toString(8)
  if (opts.sudo || opts.recursive)
    return runChecked(conn, `chmod ${opts.recursive ? '-R ' : ''}${m} -- ${shq(p)}`, !!opts.sudo, tt('變更權限失敗'))
  const s = await conn.sftp()
  await sftpCall<void>((cb) => s.chmod(p, mode & 0o7777, cb as never), tt('變更權限失敗'))
}

export async function chownPath(
  conn: SshConnection,
  p: string,
  owner: string,
  opts: { recursive?: boolean } = {}
): Promise<void> {
  if (!/^[A-Za-z0-9._-]+(:[A-Za-z0-9._-]*)?$/.test(owner)) throw new YtError('INVALID', tt('擁有者格式不正確（例：user 或 user:group）'))
  return runChecked(conn, `chown ${opts.recursive ? '-R ' : ''}${owner} -- ${shq(p)}`, true, tt('變更擁有者失敗'))
}

/** 上傳剪貼簿圖片等小型資料到遠端 ~/.cache/yuntechtty/paste/，回傳絕對路徑 */
export async function uploadPaste(conn: SshConnection, buf: Buffer, ext: string): Promise<string> {
  const home = conn.homeDir || (await conn.realpath('.'))
  const base = posix.join(home, '.cache/yuntechtty')
  const dir = posix.join(base, 'paste')
  // 截圖可能含個人資料：資料夾只給自己讀寫（共用主機上其他使用者看不到），並清掉 7 天前的舊圖
  await conn.execText(
    `umask 077; mkdir -p ${shq(dir)} && chmod 700 ${shq(base)} ${shq(dir)}; ` +
      `find ${shq(dir)} -maxdepth 1 -type f -name 'paste-*' -mtime +7 -exec rm -f {} + 2>/dev/null; true`
  )
  const d = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  const name = `paste-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(
    d.getMinutes()
  )}${pad(d.getSeconds())}-${randomBytes(2).toString('hex')}.${ext.replace(/[^a-z0-9]/gi, '') || 'png'}`
  const p = posix.join(dir, name)
  await writeBuffer(conn, p, buf, false, 0o600)
  return p
}
