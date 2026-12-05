import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { SFTPWrapper, Stats } from 'ssh2'
import { posix, shq } from '@shared/shell'
import type { TransferInfo } from '@shared/types'
import type { SshConnection, UiBridge } from './connection'
import { YtError, toYtError } from './errors'
import { exists, sftpStat } from './files'
import { t as tt } from '@shared/i18n'

interface PlanFile {
  local: string
  remote: string
  size: number
}

export interface Plan {
  dirs: string[]
  files: PlanFile[]
  total: number
}

const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i

/**
 * 把遠端檔名轉成安全的本機檔名。檔名由伺服器提供，可能含有 `/`、`..`，
 * 或在 Windows 上被當成路徑分隔的 `\`（Linux 允許檔名中有反斜線），直接 join 會寫到下載資料夾以外。
 */
export function safeLocalName(name: string, platform: NodeJS.Platform = process.platform): string {
  let n = name.replace(/[\x00-\x1f\x7f]/g, '_').replace(/\//g, '_')
  if (platform === 'win32') {
    n = n.replace(/[\\<>:"|?*]/g, '_').replace(/[. ]+$/, '')
    if (WIN_RESERVED.test(n)) n = '_' + n
  }
  if (n === '' || n === '.' || n === '..') n = '_' + n
  return n
}

/** 確認 target 在 base 之內（防止路徑穿越），回傳 target */
export function insideDir(base: string, target: string, p: typeof path = path): string {
  const b = p.resolve(base)
  const t = p.resolve(target)
  if (t !== b && !t.startsWith(b.endsWith(p.sep) ? b : b + p.sep))
    throw new YtError('UNSAFE_PATH', tt('拒絕寫入下載資料夾以外的位置：{target}', { target }))
  return t
}

function sftpCall<T>(fn: (cb: (err: Error | null | undefined, r?: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => fn((err, r) => (err ? reject(toYtError(err)) : resolve(r as T))))
}

async function walkLocal(local: string, remoteBase: string, plan: Plan): Promise<void> {
  const st = await fs.promises.stat(local)
  const remote = posix.join(remoteBase, path.basename(local))
  if (st.isDirectory()) {
    plan.dirs.push(remote)
    for (const ent of await fs.promises.readdir(local, { withFileTypes: true })) {
      if (ent.isSymbolicLink()) continue
      await walkLocal(path.join(local, ent.name), remote, plan)
    }
  } else if (st.isFile()) {
    plan.files.push({ local, remote, size: st.size })
    plan.total += st.size
  }
}

export async function walkRemote(s: SFTPWrapper, remote: string, localBase: string, plan: Plan, isDir?: boolean): Promise<void> {
  const local = insideDir(localBase, path.join(localBase, safeLocalName(posix.basename(remote))))
  let dir = isDir
  let size = 0
  if (dir === undefined) {
    const st = await sftpStat(s, remote)
    dir = st.isDirectory()
    size = Number(st.size) || 0
  }
  if (dir) {
    plan.dirs.push(local)
    const items = await sftpCall<{ filename: string; attrs: Stats }[]>((cb) => s.readdir(remote, cb as never))
    for (const it of items) {
      if (it.filename === '.' || it.filename === '..') continue
      const mode = it.attrs.mode & 0o170000
      if (mode === 0o120000) continue // 略過符號連結，避免循環
      const child = posix.join(remote, it.filename)
      if (mode === 0o040000) await walkRemote(s, child, local, plan, true)
      else {
        plan.files.push({ remote: child, local: insideDir(local, path.join(local, safeLocalName(it.filename))), size: Number(it.attrs.size) || 0 })
        plan.total += Number(it.attrs.size) || 0
      }
    }
  } else {
    if (!size) size = Number((await sftpStat(s, remote)).size) || 0
    plan.files.push({ remote, local, size })
    plan.total += size
  }
}

/** 上傳／下載管理，進度透過 emit 回報 */
export class Transfers {
  private canceled = new Set<string>()

  constructor(private emit: (t: TransferInfo) => void) {}

  cancel(id: string): void {
    this.canceled.add(id)
  }

  private tracker(info: TransferInfo): { add(n: number): void; flush(): void } {
    let last = 0
    return {
      add: (n: number) => {
        info.bytes += n
        const now = Date.now()
        if (now - last > 120) {
          last = now
          this.emit({ ...info })
        }
      },
      flush: () => this.emit({ ...info })
    }
  }

  async upload(
    conn: SshConnection,
    connId: string,
    localPaths: string[],
    remoteDir: string,
    ui: UiBridge,
    opts: { sudo?: boolean } = {}
  ): Promise<TransferInfo> {
    const s = await conn.sftp()
    const plan: Plan = { dirs: [], files: [], total: 0 }
    for (const lp of localPaths) await walkLocal(lp, remoteDir, plan)
    const tops = localPaths.map((lp) => posix.join(remoteDir, path.basename(lp)))
    const conflicts: string[] = []
    for (const t of tops) if (await exists(s, t)) conflicts.push(posix.basename(t))
    if (conflicts.length) {
      const ok = await ui.confirm({
        title: tt('覆寫確認'),
        message: tt('遠端已存在：{v}{v2}\n要覆寫嗎？', { v: conflicts.slice(0, 8).join('、'), v2: conflicts.length > 8 ? ' …' : '' }),
        danger: true,
        okLabel: tt('覆寫')
      })
      if (!ok) throw new YtError('CANCELED', tt('已取消上傳'))
    }
    const info: TransferInfo = {
      id: randomUUID(),
      connId,
      direction: 'upload',
      label: localPaths.length === 1 ? path.basename(localPaths[0]) : tt('{length} 個項目', { length: localPaths.length }),
      bytes: 0,
      total: plan.total,
      files: plan.files.length,
      filesDone: 0,
      status: 'running'
    }
    const tr = this.tracker(info)
    tr.flush()
    try {
      for (const d of plan.dirs) {
        if (opts.sudo) {
          const r = await conn.sudoExec(`mkdir -p -- ${shq(d)}`)
          if (r.code !== 0) throw new YtError('ERROR', r.stderrText.trim())
        } else if (!(await exists(s, d))) await sftpCall<void>((cb) => s.mkdir(d, cb as never))
      }
      for (const f of plan.files) {
        if (this.canceled.has(info.id)) throw new YtError('CANCELED', tt('已取消'))
        const target = opts.sudo ? `/tmp/.yuntechtty-up-${randomUUID()}` : f.remote
        let prev = 0
        await sftpCall<void>((cb) =>
          s.fastPut(
            f.local,
            target,
            {
              step: (done: number) => {
                tr.add(done - prev)
                prev = done
              }
            },
            cb as never
          )
        )
        if (opts.sudo) {
          try {
            const r = await conn.sudoExec(`cp -- ${shq(target)} ${shq(f.remote)}`)
            if (r.code !== 0) throw new YtError('ERROR', r.stderrText.trim())
          } finally {
            await sftpCall<void>((cb) => s.unlink(target, cb as never)).catch(() => undefined)
          }
        }
        info.filesDone++
        tr.flush()
      }
      info.status = 'done'
    } catch (e) {
      const err = toYtError(e)
      info.status = err.code === 'CANCELED' ? 'canceled' : 'error'
      info.error = err.message.replace(/^\[\w+\]\s*/, '')
    } finally {
      this.canceled.delete(info.id)
      tr.flush()
    }
    return info
  }

  async download(
    conn: SshConnection,
    connId: string,
    remotePaths: string[],
    localDir: string,
    ui: UiBridge,
    opts: { sudo?: boolean } = {}
  ): Promise<TransferInfo> {
    const s = await conn.sftp()
    const plan: Plan = { dirs: [], files: [], total: 0 }
    if (opts.sudo) {
      for (const rp of remotePaths)
        plan.files.push({ remote: rp, local: insideDir(localDir, path.join(localDir, safeLocalName(posix.basename(rp)))), size: 0 })
    } else {
      for (const rp of remotePaths) await walkRemote(s, rp, localDir, plan)
    }
    const conflicts = remotePaths.map((rp) => safeLocalName(posix.basename(rp))).filter((n) => fs.existsSync(path.join(localDir, n)))
    if (conflicts.length) {
      const ok = await ui.confirm({
        title: tt('覆寫確認'),
        message: tt('本機已存在：{v}{v2}\n要覆寫嗎？', { v: conflicts.slice(0, 8).join('、'), v2: conflicts.length > 8 ? ' …' : '' }),
        danger: true,
        okLabel: tt('覆寫')
      })
      if (!ok) throw new YtError('CANCELED', tt('已取消下載'))
    }
    const info: TransferInfo = {
      id: randomUUID(),
      connId,
      direction: 'download',
      label: remotePaths.length === 1 ? posix.basename(remotePaths[0]) : tt('{length} 個項目', { length: remotePaths.length }),
      bytes: 0,
      total: plan.total,
      files: plan.files.length,
      filesDone: 0,
      status: 'running'
    }
    const tr = this.tracker(info)
    tr.flush()
    try {
      for (const d of plan.dirs) await fs.promises.mkdir(d, { recursive: true })
      for (const f of plan.files) {
        if (this.canceled.has(info.id)) throw new YtError('CANCELED', tt('已取消'))
        if (opts.sudo) {
          const out = fs.createWriteStream(f.local)
          try {
            const r = await conn.sudoExec(`cat -- ${shq(f.remote)}`, {
              onStdout: (d) => {
                out.write(d)
                tr.add(d.length)
              },
              timeoutMs: 0
            })
            if (r.code !== 0) throw new YtError('ERROR', r.stderrText.trim() || tt('下載失敗（sudo 模式不支援資料夾）'))
          } finally {
            await new Promise<void>((res) => out.end(() => res()))
          }
        } else {
          let prev = 0
          await sftpCall<void>((cb) =>
            s.fastGet(
              f.remote,
              f.local,
              {
                step: (done: number) => {
                  tr.add(done - prev)
                  prev = done
                }
              },
              cb as never
            )
          )
        }
        info.filesDone++
        tr.flush()
      }
      info.status = 'done'
    } catch (e) {
      const err = toYtError(e)
      info.status = err.code === 'CANCELED' ? 'canceled' : 'error'
      info.error = err.message.replace(/^\[\w+\]\s*/, '')
    } finally {
      this.canceled.delete(info.id)
      tr.flush()
    }
    return info
  }
}
