/** 判斷文字是否大多已是中文（自動翻譯時略過） */
export function mostlyChinese(text: string): boolean {
  const letters = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '')
  const cjk = (letters.match(/[㐀-鿿]/g) ?? []).length
  const latin = (letters.match(/[A-Za-z]/g) ?? []).length
  return cjk > 0 && cjk * 2 >= latin
}

/**
 * 貼進終端機前的清理：移除控制字元（保留 Tab 與換行）與 Unicode 雙向控制字元。
 * - ESC 可組出 `ESC[201~` 提前結束 bracketed paste，讓後面的內容直接被執行（pastejacking）
 * - 雙向控制字元（Trojan Source）會讓畫面上看到的指令與實際送出的不同
 */
export function sanitizePaste(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
}

/** OSC 52 寫入剪貼簿的上限（解碼後的位元組數） */
export const OSC52_MAX_BYTES = 1024 * 1024

/**
 * 解析 OSC 52（遠端程式設定剪貼簿）：內容為 `Pc;Pd`，Pc 是目標（c、p、s…），Pd 是 base64。
 * tmux 開啟滑鼠模式時，拖曳選取的文字就是用這個方式交給外層終端機。
 * 讀取剪貼簿的要求（Pd 為 ?）、清除（Pd 為空）、格式錯誤或過大時回傳 null。
 * 解碼後套用 sanitizePaste，避免把跳脫序列等控制字元放進使用者的剪貼簿。
 */
export function parseOsc52(data: string): string | null {
  const i = data.indexOf(';')
  if (i < 0) return null
  if (!/^[cpqs0-7]*$/.test(data.slice(0, i))) return null
  const b64 = data.slice(i + 1).replace(/\s+/g, '')
  if (!b64 || b64 === '?' || b64.length > Math.ceil(OSC52_MAX_BYTES / 3) * 4) return null
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return null
  try {
    const bin = atob(b64)
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
    const text = sanitizePaste(new TextDecoder('utf-8').decode(bytes))
    return text || null
  } catch {
    return null
  }
}

/** 指令看起來含有密碼或金鑰（例如 mysql -pXXX、chpasswd、--password=…），不應寫入歷史紀錄 */
export function looksSensitive(cmd: string): boolean {
  return /pass(?:word|wd|phrase)?\b|passwd|secret|token|api[_-]?key|private[_-]?key|chpasswd|identified\s+by|\s-p\S|sk-[a-z0-9-]{8,}/i.test(cmd)
}
