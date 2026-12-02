import { shq } from '@shared/shell'
import type { RemoteEnvInfo, TmuxSession } from '@shared/types'
import type { SshConnection } from './connection'

const EXTRA_DIRS = [
  '$HOME/.local/bin',
  '$HOME/.npm-global/bin',
  '$HOME/.bun/bin',
  '$HOME/.volta/bin',
  '$HOME/.cargo/bin',
  '$HOME/bin',
  '/usr/local/bin',
  '/opt/homebrew/bin',
  '/snap/bin'
]

/**
 * 取得使用者「互動式登入 shell」的 PATH。
 * ssh exec 預設是非互動 shell，不會載入 .bashrc 裡的 nvm 等設定，所以要另外問一次。
 */
export async function interactivePath(conn: SshConnection): Promise<string | null> {
  if (conn.interactivePath !== undefined) return conn.interactivePath
  conn.interactivePath = await fetchInteractivePath(conn)
  return conn.interactivePath
}

async function fetchInteractivePath(conn: SshConnection): Promise<string | null> {
  const inner = `printf '\\n__YTPATH__%s__YTEND__\\n' "$PATH"`
  const cmd =
    `T=; command -v timeout >/dev/null 2>&1 && T='timeout 8'; ` +
    `$T "\${SHELL:-/bin/sh}" -lic ${shq(inner)} </dev/null 2>/dev/null`
  try {
    const r = await conn.execText(cmd, 12000)
    const m = /__YTPATH__([\s\S]*?)__YTEND__/.exec(r.stdout)
    if (!m) return null
    let p = m[1].trim()
    // fish 會以空白連接 list
    if (!p.includes(':') && p.includes(' ')) p = p.split(/\s+/).join(':')
    return p
  } catch {
    return null
  }
}

const SAFE_CMD = /^[A-Za-z0-9._+-]+$/

export async function detectRemoteEnv(
  conn: SshConnection,
  agents: { id: string; command: string }[]
): Promise<RemoteEnvInfo> {
  const ipath = await interactivePath(conn)
  const names = new Map<string, string>()
  for (const a of agents) {
    const first = a.command.trim().split(/\s+/)[0]
    if (SAFE_CMD.test(first)) names.set(a.id, first)
  }
  const cmds = Array.from(new Set([...names.values(), 'tmux', 'node', 'npm', 'git']))
  const script = [
    ipath ? `PATH=${shq(ipath)}:"$PATH"` : '',
    `PATH="$PATH:${EXTRA_DIRS.join(':')}"`,
    'for d in "$HOME"/.nvm/versions/node/*/bin; do [ -d "$d" ] && PATH="$PATH:$d"; done',
    'export PATH',
    `for c in ${cmds.map(shq).join(' ')}; do printf '__YT__%s\\t%s\\n' "$c" "$(command -v "$c" 2>/dev/null)"; done`,
    `printf '__YT__@os\\t%s\\n' "$( ( . /etc/os-release 2>/dev/null && printf '%s' "$PRETTY_NAME" ) || uname -sr)"`,
    `printf '__YT__@shell\\t%s\\n' "\${SHELL:-}"`,
    `printf '__YT__@nodev\\t%s\\n' "$(node -v 2>/dev/null)"`
  ]
    .filter(Boolean)
    .join('\n')
  const r = await conn.execText(`sh -c ${shq(script)}`, 15000)
  const found = new Map<string, string>()
  for (const line of r.stdout.split('\n')) {
    const m = /^__YT__([^\t]+)\t(.*)$/.exec(line)
    if (m) found.set(m[1], m[2].trim())
  }
  const agentsOut: Record<string, string | null> = {}
  for (const a of agents) {
    const n = names.get(a.id)
    agentsOut[a.id] = n ? found.get(n) || null : null
  }
  const nodev = found.get('@nodev') || ''
  return {
    agents: agentsOut,
    tmux: found.get('tmux') || null,
    node: found.get('node') ? `${found.get('node')}${nodev ? ` (${nodev})` : ''}` : null,
    npm: found.get('npm') || null,
    git: found.get('git') || null,
    os: found.get('@os') || '',
    shell: found.get('@shell') || ''
  }
}

const TMUX_PATH = 'PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin"'

export async function listTmux(conn: SshConnection): Promise<TmuxSession[]> {
  const r = await conn.execText(
    `${TMUX_PATH} tmux ls -F '#{session_name}\t#{session_windows}\t#{session_attached}\t#{session_created}' 2>/dev/null`,
    10000
  )
  if (r.code !== 0) return []
  return r.stdout
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [name, windows, attached, created] = l.split('\t')
      return {
        name,
        windows: Number(windows) || 1,
        attached: Number(attached) > 0,
        created: (Number(created) || 0) * 1000
      }
    })
}

export async function killTmux(conn: SshConnection, name: string): Promise<void> {
  await conn.execText(`${TMUX_PATH} tmux kill-session -t ${shq('=' + name)}`, 10000)
}
