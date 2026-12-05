import { t, tk } from '@shared/i18n'
/** 帶錯誤碼的錯誤；訊息格式為 "[CODE] 說明"，跨 IPC 後介面可用 errorCode() 取回 */
export class YtError extends Error {
  constructor(
    public code: string,
    message: string
  ) {
    super(`[${code}] ${message}`)
  }
}

const SFTP_CODES: Record<number, [string, string]> = {
  2: ['ENOENT', tk('檔案或目錄不存在')],
  3: ['EACCES', tk('權限不足')],
  4: ['FAILURE', tk('操作失敗')],
  8: ['UNSUPPORTED', tk('伺服器不支援此操作')]
}

/** 將 ssh2 / Node 錯誤轉成使用者看得懂的中文訊息 */
export function toYtError(e: unknown, context = ''): YtError {
  if (e instanceof YtError) return e
  const err = e as NodeJS.ErrnoException & { level?: string; code?: string | number }
  const msg = String(err?.message ?? e)
  const prefix = context ? t('{context}：', { context }) : ''
  if (typeof err?.code === 'number' && SFTP_CODES[err.code]) {
    const [c, m] = SFTP_CODES[err.code]
    return new YtError(c, `${prefix}${t(m)}`)
  }
  switch (err?.code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return new YtError('NETWORK', t('{prefix}找不到主機（DNS 解析失敗）', { prefix }))
    case 'ECONNREFUSED':
      return new YtError('NETWORK', t('{prefix}連線被拒絕，請確認主機與連接埠，以及 sshd 是否執行中', { prefix }))
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return new YtError('NETWORK', t('{prefix}無法到達主機（網路不通）', { prefix }))
    case 'ETIMEDOUT':
      return new YtError('TIMEOUT', t('{prefix}連線逾時', { prefix }))
    case 'ECONNRESET':
      return new YtError('NETWORK', t('{prefix}連線被重設', { prefix }))
    case 'EACCES':
    case 'EPERM':
      return new YtError('EACCES', t('{prefix}權限不足', { prefix }))
    case 'ENOENT':
      return new YtError('ENOENT', t('{prefix}檔案或目錄不存在', { prefix }))
    case 'EEXIST':
      return new YtError('EEXIST', t('{prefix}已經存在', { prefix }))
    case 'EADDRINUSE':
      return new YtError('EADDRINUSE', t('{prefix}本機連接埠已被使用', { prefix }))
  }
  if (/Permission denied/i.test(msg)) return new YtError('EACCES', t('{prefix}權限不足', { prefix }))
  if (/No such file/i.test(msg)) return new YtError('ENOENT', t('{prefix}檔案或目錄不存在', { prefix }))
  if (/All configured authentication methods failed/i.test(msg))
    return new YtError('AUTH', t('{prefix}驗證失敗：所有驗證方式都未通過', { prefix }))
  if (/Timed out while waiting for handshake/i.test(msg)) return new YtError('TIMEOUT', t('{prefix}SSH 交握逾時', { prefix }))
  if (/open failed|administratively prohibited|Channel open failure/i.test(msg))
    return new YtError(
      'CHANNEL',
      t('{prefix}伺服器拒絕開啟新通道（可能已達 sshd 的 MaxSessions 上限，預設 10 個）。請關閉部分分頁，或對同一主機另開一條連線。', { prefix })
    )
  if (/Not connected|No response from server/i.test(msg)) return new YtError('NOTCONNECTED', t('{prefix}連線已中斷', { prefix }))
  return new YtError('ERROR', prefix + msg)
}
