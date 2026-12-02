import iconv from 'iconv-lite'

export function isProbablyBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true
  return false
}

/** 解碼文字檔：BOM → UTF-8（嚴格）→ 備用編碼（預設 Big5，適合台灣常見舊檔） */
export function decodeText(buf: Buffer, fallback = 'big5'): { text: string; encoding: string } {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf)
    return { text: buf.subarray(3).toString('utf8'), encoding: 'utf8bom' }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe)
    return { text: iconv.decode(buf.subarray(2), 'utf16le'), encoding: 'utf16le' }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff)
    return { text: iconv.decode(buf.subarray(2), 'utf16be'), encoding: 'utf16be' }
  if (isProbablyBinary(buf)) throw Object.assign(new Error('binary'), { code: 'BINARY' })
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf8' }
  } catch {
    const enc = iconv.encodingExists(fallback) ? fallback : 'latin1'
    return { text: iconv.decode(buf, enc), encoding: enc }
  }
}

export function encodeText(text: string, encoding: string): Buffer {
  switch (encoding) {
    case 'utf8':
      return Buffer.from(text, 'utf8')
    case 'utf8bom':
      return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')])
    case 'utf16le':
      return Buffer.concat([Buffer.from([0xff, 0xfe]), iconv.encode(text, 'utf16le')])
    case 'utf16be':
      return Buffer.concat([Buffer.from([0xfe, 0xff]), iconv.encode(text, 'utf16be')])
    default:
      return iconv.encodingExists(encoding) ? iconv.encode(text, encoding) : Buffer.from(text, 'utf8')
  }
}
