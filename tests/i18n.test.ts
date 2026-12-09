import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { DICTS, getLang, resolveLang, setLang, t, tIn } from '@shared/i18n'
import { systemPrompt } from '../src/main/core/ai'
import { assessRisk } from '@shared/cmd'

afterEach(() => setLang('zh-TW'))

describe('介面語言', () => {
  it('跟隨系統時依作業系統語言挑選', () => {
    expect(resolveLang('auto', ['zh-TW'])).toBe('zh-TW')
    expect(resolveLang('auto', ['zh-HK'])).toBe('zh-TW')
    expect(resolveLang('auto', ['zh-Hant-TW'])).toBe('zh-TW')
    expect(resolveLang('auto', ['zh-CN'])).toBe('zh-CN')
    expect(resolveLang('auto', ['zh-Hans-SG'])).toBe('zh-CN')
    expect(resolveLang('auto', ['ja-JP'])).toBe('ja')
    expect(resolveLang('auto', ['en-US'])).toBe('en')
    // 不支援的語言跳過，看下一個偏好
    expect(resolveLang('auto', ['fr-FR', 'ja'])).toBe('ja')
    expect(resolveLang('auto', ['de-DE'])).toBe('en')
    expect(resolveLang(undefined, [])).toBe('en')
    // 明確指定時不看系統語言
    expect(resolveLang('ja', ['zh-TW'])).toBe('ja')
  })

  it('t() 依目前語言翻譯並代入參數，找不到時顯示原文', () => {
    expect(t('設定')).toBe('設定')
    setLang('en')
    expect(getLang()).toBe('en')
    expect(t('設定')).toBe('Settings')
    expect(t('連線到 {host}:{port} 逾時', { host: 'h', port: 22 })).toBe('Connection to h:22 timed out')
    expect(t('沒有翻譯的字串 {x}', { x: 1 })).toBe('沒有翻譯的字串 1')
    setLang('ja')
    expect(t('完成')).toBe('完了')
    setLang('zh-CN')
    expect(t('連接埠轉送（本機 → 遠端）')).toBe('端口转发（本地 → 远程）')
    expect(tIn('en', '取消')).toBe('Cancel')
  })

  it('每一條原文在三種語言都有翻譯，且參數一致', () => {
    // 與 node scripts/i18n.mjs 相同的檢查：有缺少或參數不符時結束代碼非 0
    expect(() => execFileSync(process.execPath, ['scripts/i18n.mjs'], { stdio: 'pipe' })).not.toThrow()
    for (const dict of Object.values(DICTS)) expect(Object.keys(dict).length).toBeGreaterThan(1000)
  })

  it('AI 提示詞：繁體中文維持原樣，其他語言要求以該語言回覆並翻譯標題', () => {
    expect(systemPrompt('summary', 'zh-TW')).toContain('## 待辦與下一步')
    const ja = systemPrompt('summary', 'ja')
    expect(ja).toContain('Japanese')
    expect(ja).toContain('## ' + tIn('ja', '待辦與下一步'))
    expect(systemPrompt('translate', 'en')).toContain('into English')
    expect(systemPrompt('suggest', 'zh-CN')).toContain('Simplified Chinese')
    // 追問：每種語言都有提示詞，並要求只根據提供的內容回答
    expect(systemPrompt('ask', 'zh-TW')).toContain('【問題】')
    for (const lang of ['zh-CN', 'ja', 'en'] as const) expect(systemPrompt('ask', lang)).toMatch(/follow-up[\s\S]*only from the provided material/)
  })

  it('指令風險說明跟著語言', () => {
    setLang('en')
    expect(assessRisk('sudo rm -rf /').reasons.join(' ')).toMatch(/root/)
    setLang('zh-TW')
    expect(assessRisk('sudo rm -rf /').reasons.join(' ')).toContain('根目錄')
  })
})
