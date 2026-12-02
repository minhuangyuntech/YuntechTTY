import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from('enc:' + s),
    decryptString: (b: Buffer) => b.toString().replace(/^enc:/, '')
  }
}))

const { Store } = await import('../src/main/store')

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'yt-store-'))
}

describe('Store AI settings', () => {
  it('migrates OpenAI-compatible OpenRouter settings to the OpenRouter provider', () => {
    const dir = tmp()
    fs.writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({ ai: { provider: 'openai', openaiBaseUrl: 'https://openrouter.ai/api/v1', openaiModel: 'anthropic/claude-haiku-5-5' } })
    )
    fs.writeFileSync(path.join(dir, 'secrets.json'), JSON.stringify({ openai: Buffer.from('enc:sk-or-v1-old').toString('base64') }))
    const s = new Store(dir)
    expect(s.settings.ai.provider).toBe('openrouter')
    expect(s.settings.ai.openrouterModel).toBe('anthropic/claude-haiku-5-5')
    expect(s.settings.ai.openrouterBaseUrl).toBe('https://openrouter.ai/api/v1')
    expect(s.settings.ai.openaiModel).toBe('')
    expect(s.getAiKey('openrouter')).toEqual({ key: 'sk-or-v1-old', source: 'saved' })
    expect(s.getAiKey('openai').source).not.toBe('saved')
    // 寫回磁碟，下次啟動不會再遷移
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).ai.provider).toBe('openrouter')
  })

  it('keeps other providers untouched and reads OPENROUTER_API_KEY', () => {
    const dir = tmp()
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ ai: { provider: 'openai', openaiBaseUrl: 'http://localhost:11434/v1' } }))
    const s = new Store(dir)
    expect(s.settings.ai.provider).toBe('openai')
    process.env.OPENROUTER_API_KEY = 'sk-or-env'
    try {
      expect(s.getAiKey('openrouter')).toEqual({ key: 'sk-or-env', source: 'env' })
      s.setAiKey('openrouter', ' sk-or-saved ')
      expect(s.getAiKey('openrouter')).toEqual({ key: 'sk-or-saved', source: 'saved' })
    } finally {
      delete process.env.OPENROUTER_API_KEY
    }
  })
})
