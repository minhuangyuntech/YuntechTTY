// 介面語言。原始碼中的字串就是繁體中文原文，也是翻譯的鍵：
// t('已連線') 在其他語言時查 locales/<語言>.ts，找不到就顯示原文。
// 參數用 {名稱}：t('已轉送 {local} → {remote}', { local, remote })。
import en from './locales/en'
import ja from './locales/ja'
import zhCN from './locales/zh-CN'

export type Lang = 'zh-TW' | 'zh-CN' | 'ja' | 'en'
export type LangSetting = Lang | 'auto'

/** 語言選單：名稱一律用該語言自己的寫法，切錯語言也看得懂 */
export const LANGS: { id: Lang; name: string }[] = [
  { id: 'zh-TW', name: '繁體中文' },
  { id: 'zh-CN', name: '简体中文' },
  { id: 'ja', name: '日本語' },
  { id: 'en', name: 'English' }
]

export const DICTS: Record<Exclude<Lang, 'zh-TW'>, Record<string, string>> = { 'zh-CN': zhCN, ja, en }

let current: Lang = 'zh-TW'
const listeners = new Set<(lang: Lang) => void>()

/** 「跟隨系統」時依作業系統語言挑選；都不符合時用英文 */
export function resolveLang(setting: LangSetting | undefined, locales: readonly (string | undefined)[]): Lang {
  if (setting && setting !== 'auto') return setting
  for (const raw of locales) {
    const l = (raw ?? '').toLowerCase().replace('_', '-')
    if (!l) continue
    if (l === 'zh' || l.startsWith('zh-')) {
      return /^zh-(cn|sg|my|hans)/.test(l) ? 'zh-CN' : 'zh-TW'
    }
    if (l === 'ja' || l.startsWith('ja-')) return 'ja'
    if (l === 'en' || l.startsWith('en-')) return 'en'
  }
  return 'en'
}

export function getLang(): Lang {
  return current
}

export function setLang(lang: Lang): void {
  if (lang === current) return
  current = lang
  for (const fn of listeners) fn(lang)
}

export function onLangChange(fn: (lang: Lang) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export type TParams = Record<string, string | number | undefined | null>

function fill(s: string, params?: TParams): string {
  if (!params) return s
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k] ?? '') : m))
}

/** 指定語言翻譯（例如 AI 提示詞依介面語言輸出） */
export function tIn(lang: Lang, src: string, params?: TParams): string {
  const dict = lang === 'zh-TW' ? undefined : DICTS[lang]
  return fill(dict?.[src] || src, params)
}

/** 以目前的介面語言翻譯 */
export function t(src: string, params?: TParams): string {
  return tIn(current, src, params)
}

/**
 * 標記「之後才翻譯」的字串：模組載入時就建立的常數（選單、說明清單）用它，
 * 顯示時再呼叫 t()，切換語言才會跟著變。
 */
export function tk(src: string): string {
  return src
}

/** AI 回覆要使用的語言（放進提示詞） */
export const AI_OUTPUT_LANG: Record<Lang, string> = {
  'zh-TW': '台灣慣用的繁體中文',
  'zh-CN': 'Simplified Chinese as used in mainland China (简体中文)',
  ja: 'Japanese (日本語)',
  en: 'English'
}
