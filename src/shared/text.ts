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

/** 指令看起來含有密碼或金鑰（例如 mysql -pXXX、chpasswd、--password=…），不應寫入歷史紀錄 */
export function looksSensitive(cmd: string): boolean {
  return /pass(?:word|wd|phrase)?\b|passwd|secret|token|api[_-]?key|private[_-]?key|chpasswd|identified\s+by|\s-p\S|sk-[a-z0-9-]{8,}/i.test(cmd)
}
