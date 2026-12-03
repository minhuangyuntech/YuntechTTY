import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

export interface SshConfigHost {
  alias: string
  hostName: string
  user?: string
  port?: number
  identityFile?: string
  proxyJump?: string
  forwardX11?: boolean
}

function expandHome(p: string): string {
  return p.replace(/^~(?=$|[\\/])/, os.homedir())
}

/** 解析 ~/.ssh/config 中「非萬用字元」的 Host 區塊，用於一鍵匯入連線設定 */
export function parseSshConfig(content: string): SshConfigHost[] {
  const hosts: SshConfigHost[] = []
  let current: SshConfigHost[] = []
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim()
    if (!line) continue
    const m = /^(\S+)\s*(?:=\s*|\s+)(.+)$/.exec(line)
    if (!m) continue
    const key = m[1].toLowerCase()
    const value = m[2].trim().replace(/^"(.*)"$/, '$1')
    if (key === 'host') {
      current = value
        .split(/\s+/)
        .filter((a) => !/[*?!]/.test(a))
        .map((alias) => ({ alias, hostName: alias }))
      hosts.push(...current)
      continue
    }
    if (key === 'match') {
      current = []
      continue
    }
    for (const h of current) {
      if (key === 'hostname') h.hostName = value
      else if (key === 'user') h.user = value
      else if (key === 'port') h.port = Number(value) || undefined
      else if (key === 'identityfile' && !h.identityFile) h.identityFile = expandHome(value)
      else if (key === 'proxyjump') h.proxyJump = value.split(',')[0].trim()
      else if ((key === 'forwardx11' || key === 'forwardx11trusted') && h.forwardX11 === undefined) h.forwardX11 = /^yes$/i.test(value)
    }
  }
  return hosts
}

export function readUserSshConfig(): SshConfigHost[] {
  const f = path.join(os.homedir(), '.ssh', 'config')
  try {
    return parseSshConfig(fs.readFileSync(f, 'utf8'))
  } catch {
    return []
  }
}

export function readOpenSshKnownHosts(): string | null {
  try {
    return fs.readFileSync(path.join(os.homedir(), '.ssh', 'known_hosts'), 'utf8')
  } catch {
    return null
  }
}
