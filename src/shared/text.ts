/** 判斷文字是否大多已是中文（自動翻譯時略過） */
export function mostlyChinese(text: string): boolean {
  const letters = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '')
  const cjk = (letters.match(/[㐀-鿿]/g) ?? []).length
  const latin = (letters.match(/[A-Za-z]/g) ?? []).length
  return cjk > 0 && cjk * 2 >= latin
}
