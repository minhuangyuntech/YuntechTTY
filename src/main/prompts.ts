import { randomUUID } from 'node:crypto'
import type { BrowserWindow } from 'electron'
import type { HostKeyDecision, PromptRequest, SecretAnswer } from '@shared/types'
import type { UiBridge } from './core/connection'

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never

/** 主程序 → 介面的對話框請求（主機金鑰、密碼、2FA、確認），以 id 配對回應 */
export class PromptBroker implements UiBridge {
  private pending = new Map<string, (v: unknown) => void>()

  constructor(private getWin: () => BrowserWindow | null) {}

  private ask<T>(req: DistributiveOmit<PromptRequest, 'id'>, fallback: T): Promise<T> {
    const win = this.getWin()
    if (!win || win.isDestroyed()) return Promise.resolve(fallback)
    const id = randomUUID()
    return new Promise<T>((resolve) => {
      this.pending.set(id, resolve as (v: unknown) => void)
      win.webContents.send('prompt:request', { ...req, id })
      if (win.isMinimized()) win.restore()
      win.flashFrame(true)
    })
  }

  respond(id: string, value: unknown): void {
    const r = this.pending.get(id)
    if (!r) return
    this.pending.delete(id)
    this.getWin()?.flashFrame(false)
    r(value)
  }

  /** 視窗重新載入時，取消所有未回應的請求 */
  cancelAll(): void {
    for (const [id, r] of this.pending) {
      this.pending.delete(id)
      r(null)
    }
  }

  verifyHostKey(info: Parameters<UiBridge['verifyHostKey']>[0]): Promise<HostKeyDecision> {
    return this.ask<HostKeyDecision>({ kind: 'hostkey', ...info }, 'reject').then((v) => v ?? 'reject')
  }

  askSecret(req: Parameters<UiBridge['askSecret']>[0]): Promise<SecretAnswer | null> {
    return this.ask<SecretAnswer | null>({ kind: 'secret', ...req }, null)
  }

  askKbdInt(req: Parameters<UiBridge['askKbdInt']>[0]): Promise<string[] | null> {
    return this.ask<string[] | null>({ kind: 'kbdint', ...req }, null)
  }

  confirm(req: Parameters<UiBridge['confirm']>[0]): Promise<boolean> {
    return this.ask<boolean>({ kind: 'confirm', ...req }, false).then((v) => !!v)
  }
}
