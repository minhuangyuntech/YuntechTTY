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
  2: ['ENOENT', '檔案或目錄不存在'],
  3: ['EACCES', '權限不足'],
  4: ['FAILURE', '操作失敗'],
  8: ['UNSUPPORTED', '伺服器不支援此操作']
}

/** 將 ssh2 / Node 錯誤轉成使用者看得懂的中文訊息 */
export function toYtError(e: unknown, context = ''): YtError {
  if (e instanceof YtError) return e
  const err = e as NodeJS.ErrnoException & { level?: string; code?: string | number }
  const msg = String(err?.message ?? e)
  const prefix = context ? `${context}：` : ''
  if (typeof err?.code === 'number' && SFTP_CODES[err.code]) {
    const [c, m] = SFTP_CODES[err.code]
    return new YtError(c, `${prefix}${m}`)
  }
  switch (err?.code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return new YtError('NETWORK', `${prefix}找不到主機（DNS 解析失敗）`)
    case 'ECONNREFUSED':
      return new YtError('NETWORK', `${prefix}連線被拒絕，請確認主機與連接埠，以及 sshd 是否執行中`)
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return new YtError('NETWORK', `${prefix}無法到達主機（網路不通）`)
    case 'ETIMEDOUT':
      return new YtError('TIMEOUT', `${prefix}連線逾時`)
    case 'ECONNRESET':
      return new YtError('NETWORK', `${prefix}連線被重設`)
    case 'EACCES':
    case 'EPERM':
      return new YtError('EACCES', `${prefix}權限不足`)
    case 'ENOENT':
      return new YtError('ENOENT', `${prefix}檔案或目錄不存在`)
    case 'EEXIST':
      return new YtError('EEXIST', `${prefix}已經存在`)
    case 'EADDRINUSE':
      return new YtError('EADDRINUSE', `${prefix}本機連接埠已被使用`)
  }
  if (/Permission denied/i.test(msg)) return new YtError('EACCES', `${prefix}權限不足`)
  if (/No such file/i.test(msg)) return new YtError('ENOENT', `${prefix}檔案或目錄不存在`)
  if (/All configured authentication methods failed/i.test(msg))
    return new YtError('AUTH', `${prefix}驗證失敗：所有驗證方式都未通過`)
  if (/Timed out while waiting for handshake/i.test(msg)) return new YtError('TIMEOUT', `${prefix}SSH 交握逾時`)
  if (/open failed|administratively prohibited|Channel open failure/i.test(msg))
    return new YtError(
      'CHANNEL',
      `${prefix}伺服器拒絕開啟新通道（可能已達 sshd 的 MaxSessions 上限，預設 10 個）。請關閉部分分頁，或對同一主機另開一條連線。`
    )
  if (/Not connected|No response from server/i.test(msg)) return new YtError('NOTCONNECTED', `${prefix}連線已中斷`)
  return new YtError('ERROR', prefix + msg)
}
