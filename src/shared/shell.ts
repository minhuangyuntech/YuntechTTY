// 遠端 POSIX shell 指令組裝工具。所有要放進遠端指令的使用者字串都必須經過 shq()。

/** 以單引號安全包住字串：abc'd → 'abc'\''d' */
export function shq(s: string): string {
  return "'" + String(s).replace(/'/g, "'\\''") + "'"
}

export const posix = {
  join(...parts: string[]): string {
    const joined = parts.filter((p) => p !== '').join('/')
    return posix.normalize(joined)
  },
  normalize(p: string): string {
    if (!p) return '.'
    const abs = p.startsWith('/')
    const out: string[] = []
    for (const seg of p.split('/')) {
      if (!seg || seg === '.') continue
      if (seg === '..') {
        if (out.length && out[out.length - 1] !== '..') out.pop()
        else if (!abs) out.push('..')
      } else out.push(seg)
    }
    const s = out.join('/')
    return abs ? '/' + s : s || '.'
  },
  dirname(p: string): string {
    const n = posix.normalize(p)
    if (n === '/') return '/'
    const i = n.lastIndexOf('/')
    if (i < 0) return '.'
    if (i === 0) return '/'
    return n.slice(0, i)
  },
  basename(p: string): string {
    const n = posix.normalize(p)
    if (n === '/') return '/'
    return n.slice(n.lastIndexOf('/') + 1)
  }
}

/** tmux session 名稱不可含 . 或 : */
export function sanitizeTmuxName(s: string): string {
  return (
    s
      .replace(/[^A-Za-z0-9_\-一-鿿]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'session'
  )
}

export interface AgentLaunchOptions {
  command: string
  args?: string
  cwd?: string
  tmuxSession?: string | null
}

/**
 * 組出在互動式 shell 中輸入的啟動指令。
 * 直接打在使用者的互動 shell 裡，PATH（nvm、~/.local/bin…）才會和平常登入時一致。
 */
export function buildAgentCommand(o: AgentLaunchOptions): string {
  const cmd = [o.command, o.args?.trim()].filter(Boolean).join(' ')
  const cwd = o.cwd && o.cwd.trim() ? o.cwd.trim() : ''
  if (!o.tmuxSession) {
    return cwd ? `cd ${shq(cwd)} && ${cmd}` : cmd
  }
  const exact = shq('=' + o.tmuxSession)
  const name = shq(o.tmuxSession)
  const cwdArg = cwd ? ` -c ${shq(cwd)}` : ''
  return (
    `tmux has-session -t ${exact} 2>/dev/null && tmux attach -t ${exact} || ` +
    `tmux new-session -s ${name}${cwdArg} \\; set-option mouse on \\; set-option history-limit 50000 \\; send-keys ${shq(cmd)} Enter`
  )
}

export function tmuxAttachCommand(session: string): string {
  return `tmux attach -t ${shq('=' + session)}`
}

export function formatMode(mode: number, type: 'file' | 'dir' | 'link' | 'other' = 'file'): string {
  const t = type === 'dir' ? 'd' : type === 'link' ? 'l' : '-'
  const bits = ['r', 'w', 'x']
  let s = ''
  for (let i = 8; i >= 0; i--) s += mode & (1 << i) ? bits[(8 - i) % 3] : '-'
  // setuid/setgid/sticky
  const arr = s.split('')
  if (mode & 0o4000) arr[2] = arr[2] === 'x' ? 's' : 'S'
  if (mode & 0o2000) arr[5] = arr[5] === 'x' ? 's' : 'S'
  if (mode & 0o1000) arr[8] = arr[8] === 'x' ? 't' : 'T'
  return t + arr.join('')
}

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`
  const u = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${u[i]}`
}

/** 從 "[EACCES] xxx" 形式的錯誤訊息取出錯誤碼 */
export function errorCode(e: unknown): string | undefined {
  const m = /\[([A-Z_]+)\]/.exec(String((e as Error)?.message ?? e))
  return m?.[1]
}

export function errorMessage(e: unknown): string {
  const msg = String((e as Error)?.message ?? e)
  return msg
    .replace(/^Error invoking remote method '[^']+': /, '')
    .replace(/^Error: /, '')
}
