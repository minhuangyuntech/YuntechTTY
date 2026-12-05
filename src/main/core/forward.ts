import * as net from 'node:net'
import type { ActiveForward, PortForwardSpec } from '@shared/types'
import type { SshConnection } from './connection'
import { toYtError } from './errors'
import { t } from '@shared/i18n'

/** 本機連接埠轉送（等同 ssh -L 127.0.0.1:local:remoteHost:remotePort） */
export class LocalForward {
  status: ActiveForward['status'] = 'stopped'
  error?: string
  private server?: net.Server
  private sockets = new Set<net.Socket>()

  constructor(
    public spec: PortForwardSpec,
    private conn: SshConnection,
    private onChange: () => void
  ) {}

  get connections(): number {
    return this.sockets.size
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = net.createServer((sock) => {
        this.sockets.add(sock)
        this.onChange()
        const done = (): void => {
          if (this.sockets.delete(sock)) this.onChange()
        }
        sock.on('close', done)
        sock.on('error', () => sock.destroy())
        sock.pause()
        this.conn
          .forwardOut(this.spec.remoteHost, this.spec.remotePort, '127.0.0.1', sock.remotePort ?? 0)
          .then((ch) => {
            ch.on('error', () => sock.destroy())
            ch.on('close', () => sock.destroy())
            sock.pipe(ch).pipe(sock)
            sock.resume()
          })
          .catch(() => sock.destroy())
      })
      server.once('error', (e) => {
        this.status = 'error'
        this.error = toYtError(e, t('無法監聽本機 {localPort}', { localPort: this.spec.localPort })).message.replace(/^\[\w+\]\s*/, '')
        this.onChange()
        reject(toYtError(e, t('無法監聽本機 {localPort}', { localPort: this.spec.localPort })))
      })
      server.listen(this.spec.localPort, '127.0.0.1', () => {
        this.server = server
        this.status = 'listening'
        this.error = undefined
        this.onChange()
        resolve()
      })
    })
  }

  stop(): void {
    for (const s of this.sockets) s.destroy()
    this.sockets.clear()
    this.server?.close()
    this.server = undefined
    this.status = 'stopped'
    this.onChange()
  }
}
