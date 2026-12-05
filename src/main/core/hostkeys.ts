import { createHash, createHmac } from 'node:crypto'
import { t } from '@shared/i18n'

/** 從 SSH wire format 公鑰取出金鑰類型，例如 ssh-ed25519 */
export function keyTypeOf(key: Buffer): string {
  if (key.length < 4) return 'unknown'
  const len = key.readUInt32BE(0)
  if (len <= 0 || len > 64 || 4 + len > key.length) return 'unknown'
  return key.subarray(4, 4 + len).toString('latin1')
}

/** 與 OpenSSH 相同格式的 SHA256 指紋 */
export function fingerprintOf(key: Buffer): string {
  return 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
}

export function knownHostsName(host: string, port: number): string {
  return port === 22 ? host : `[${host}]:${port}`
}

function patternToRegex(p: string): RegExp {
  const esc = p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp('^' + esc + '$', 'i')
}

function hostMatches(field: string, name: string): boolean {
  let matched = false
  for (const pat of field.split(',')) {
    if (!pat) continue
    if (pat.startsWith('|1|')) {
      const [, , saltB64, hashB64] = pat.split('|')
      if (!saltB64 || !hashB64) continue
      const h = createHmac('sha1', Buffer.from(saltB64, 'base64')).update(name).digest('base64')
      if (h === hashB64) matched = true
      continue
    }
    const neg = pat.startsWith('!')
    const re = patternToRegex(neg ? pat.slice(1) : pat)
    if (re.test(name)) {
      if (neg) return false
      matched = true
    }
  }
  return matched
}

export interface OpenSshCheck {
  status: 'match' | 'mismatch' | 'none'
  oldFingerprint?: string
}

/** 唯讀檢查使用者既有的 OpenSSH ~/.ssh/known_hosts，讓已信任的主機不必再確認一次 */
export function checkOpenSshKnownHosts(content: string, host: string, port: number, key: Buffer): OpenSshCheck {
  const name = knownHostsName(host, port)
  const keyB64 = key.toString('base64')
  const type = keyTypeOf(key)
  let mismatch: OpenSshCheck | null = null
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    let parts = line.split(/\s+/)
    let marker = ''
    if (parts[0].startsWith('@')) {
      marker = parts[0]
      parts = parts.slice(1)
    }
    if (parts.length < 3) continue
    const [hosts, ktype, kb64] = parts
    if (!hostMatches(hosts, name)) continue
    if (marker === '@cert-authority') continue
    if (marker === '@revoked') {
      if (kb64 === keyB64) return { status: 'mismatch', oldFingerprint: t('(已被撤銷的金鑰)') }
      continue
    }
    if (kb64 === keyB64) return { status: 'match' }
    if (ktype === type) {
      let fp = t('(未知)')
      try {
        fp = fingerprintOf(Buffer.from(kb64, 'base64'))
      } catch {
        /* ignore */
      }
      mismatch = { status: 'mismatch', oldFingerprint: fp }
    }
  }
  return mismatch ?? { status: 'none' }
}
