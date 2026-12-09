import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { clampInput, isChatModel, listModels, mostlyChinese, perMillion, runAiTask, testConnection, type FetchLike } from '../src/main/core/ai'
import { extractMessage, parseTranscript } from '../src/main/core/transcripts'

const nodeFetch: FetchLike = (url, init) => fetch(url, init) as ReturnType<FetchLike>

let server: http.Server
let base = ''
let last: { url?: string; headers?: http.IncomingHttpHeaders; body?: Record<string, unknown> } = {}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      last = { url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : undefined }
      const key = String(req.headers['x-api-key'] ?? req.headers.authorization ?? '')
      if (key.includes('bad')) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }))
        return
      }
      if (req.method === 'GET') {
        const json = (d: unknown): void => {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify(d))
        }
        const u = new URL(req.url ?? '/', 'http://x')
        if (u.pathname === '/v1/models' && req.headers['x-api-key']) {
          // Anthropic：分頁回傳
          if (!u.searchParams.get('after_id'))
            return json({ data: [{ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', type: 'model' }], has_more: true, last_id: 'claude-opus-5-5' })
          return json({ data: [{ id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5', type: 'model' }], has_more: false, last_id: 'claude-haiku-5-5' })
        }
        if (u.pathname === '/oai/v1/models')
          return json({ object: 'list', data: ['gpt-5-mini', 'text-embedding-3-small', 'whisper-1', 'gpt-4o-mini-tts', 'dall-e-3', 'gpt-5'].map((id) => ({ id, object: 'model' })) })
        if (u.pathname === '/or/api/v1/models')
          return json({
            data: [
              { id: 'z-ai/glm-5', name: 'Z.ai: GLM 5', context_length: 200000, pricing: { prompt: '0.0000006', completion: '0.0000022' } },
              { id: 'meta-llama/llama-4-scout:free', name: 'Meta: Llama 4 Scout (free)', context_length: 128000, pricing: { prompt: '0', completion: '0' } },
              { id: 'openrouter/auto', name: 'Auto Router', context_length: 2000000, pricing: { prompt: '-1', completion: '-1' } }
            ]
          })
        if (u.pathname === '/or/api/v1/key')
          return json({ data: { label: 'sk-or-v1-abc…123', usage: 1.5, limit: 10, limit_remaining: 8.5, is_free_tier: false } })
        if (u.pathname === '/html/models') {
          res.writeHead(200, { 'content-type': 'text/html' })
          return res.end('<html>not an api</html>')
        }
        res.writeHead(404, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ error: { message: 'not found' } }))
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      if (req.url === '/v1/messages') {
        const ev = (e: string, d: unknown): string => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`
        res.write(ev('message_start', { type: 'message_start', message: { id: 'm1' } }))
        res.write(ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }))
        // 刻意把一個事件切成兩段送出，測試 SSE 解析的緩衝
        const chunk = ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '你好，' } })
        res.write(chunk.slice(0, 20))
        setTimeout(() => {
          res.write(chunk.slice(20))
          res.write(ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '世界！' } }))
          res.write(ev('message_stop', { type: 'message_stop' }))
          res.end()
        }, 20)
      } else {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { role: 'assistant' } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '摘要' } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '完成' } }] })}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
      }
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => server.close())

describe('AI providers', () => {
  it('Anthropic Messages API streaming', async () => {
    const deltas: string[] = []
    const out = await runAiTask(
      { provider: 'anthropic', model: 'claude-haiku-5-5', baseUrl: base, apiKey: 'sk-ant-test' },
      'translate',
      'Hello, world!',
      { fetch: nodeFetch, onDelta: (t) => deltas.push(t) }
    )
    expect(out).toBe('你好，世界！')
    expect(deltas).toEqual(['你好，', '世界！'])
    expect(last.headers?.['x-api-key']).toBe('sk-ant-test')
    expect(last.headers?.['anthropic-version']).toBe('2023-06-01')
    expect(last.body?.model).toBe('claude-haiku-5-5')
    expect(last.body?.stream).toBe(true)
    expect(String(last.body?.system)).toContain('繁體中文')
  })

  it('OpenAI-compatible chat completions streaming', async () => {
    const out = await runAiTask(
      { provider: 'openai', model: 'some-model', baseUrl: base + '/v1', apiKey: 'sk-test' },
      'summary',
      'log text',
      { fetch: nodeFetch }
    )
    expect(out).toBe('摘要完成')
    expect(last.url).toBe('/v1/chat/completions')
    expect(last.headers?.authorization).toBe('Bearer sk-test')
    const msgs = last.body?.messages as { role: string; content: string }[]
    expect(msgs[0].role).toBe('system')
    expect(msgs[0].content).toContain('## 待辦與下一步')
  })

  it('reports auth errors and missing keys clearly', async () => {
    await expect(
      runAiTask({ provider: 'anthropic', model: 'x', baseUrl: base, apiKey: 'bad' }, 'translate', 'hi', { fetch: nodeFetch })
    ).rejects.toThrow(/AI_AUTH.*invalid x-api-key/)
    await expect(
      runAiTask({ provider: 'anthropic', model: 'x', baseUrl: base }, 'translate', 'hi', { fetch: nodeFetch })
    ).rejects.toThrow(/AI_NOKEY/)
    // 本機（Ollama 等）不需要金鑰
    await expect(
      runAiTask({ provider: 'openai', model: 'llama', baseUrl: base + '/v1' }, 'translate', 'hi', { fetch: nodeFetch })
    ).resolves.toBe('摘要完成')
  })

  it('OpenRouter chat sends attribution headers', async () => {
    const out = await runAiTask(
      { provider: 'openrouter', model: 'z-ai/glm-5', baseUrl: base + '/or/api/v1', apiKey: 'sk-or-v1-test' },
      'translate',
      'hi',
      { fetch: nodeFetch }
    )
    expect(out).toBe('摘要完成')
    expect(last.url).toBe('/or/api/v1/chat/completions')
    expect(last.headers?.authorization).toBe('Bearer sk-or-v1-test')
    expect(last.headers?.['http-referer']).toBe('https://github.com/minhuangyuntech/YuntechTTY')
    expect(last.headers?.['x-openrouter-title']).toBe('YuntechTTY')
    // OpenRouter 不是本機服務，沒有金鑰要報錯；沒有模型也要報錯
    await expect(
      runAiTask({ provider: 'openrouter', model: 'x', baseUrl: base + '/or/api/v1' }, 'translate', 'hi', { fetch: nodeFetch })
    ).rejects.toThrow(/AI_NOKEY.*OpenRouter/)
    await expect(
      runAiTask({ provider: 'openrouter', model: '', baseUrl: base + '/or/api/v1', apiKey: 'k' }, 'translate', 'hi', { fetch: nodeFetch })
    ).rejects.toThrow(/AI_MODEL/)
  })

  it('lists models for each provider', async () => {
    const a = await listModels({ provider: 'anthropic', model: '', baseUrl: base, apiKey: 'sk-ant-test' }, { fetch: nodeFetch })
    expect(a).toEqual([
      { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
      { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' }
    ])
    expect(last.url).toContain('after_id=claude-opus-5-5')
    expect(last.headers?.['anthropic-version']).toBe('2023-06-01')

    const o = await listModels({ provider: 'openai', model: '', baseUrl: base + '/oai/v1', apiKey: 'sk-test' }, { fetch: nodeFetch })
    expect(o.map((m) => m.id)).toEqual(['gpt-5', 'gpt-5-mini'])

    // OpenRouter 的模型清單不需金鑰
    const r = await listModels({ provider: 'openrouter', model: '', baseUrl: base + '/or/api/v1' }, { fetch: nodeFetch })
    expect(r.map((m) => m.id)).toEqual(['meta-llama/llama-4-scout:free', 'openrouter/auto', 'z-ai/glm-5'])
    expect(r[2]).toMatchObject({ name: 'Z.ai: GLM 5', contextLength: 200000, promptPrice: 0.6, completionPrice: 2.2 })
    expect(r[0]).toMatchObject({ promptPrice: 0, completionPrice: 0 })
    expect(r[1].promptPrice).toBeUndefined()
    expect(last.headers?.['x-openrouter-title']).toBe('YuntechTTY')

    await expect(listModels({ provider: 'anthropic', model: '', baseUrl: base }, { fetch: nodeFetch })).rejects.toThrow(/AI_NOKEY/)
    await expect(
      listModels({ provider: 'openai', model: '', baseUrl: base + '/html', apiKey: 'k' }, { fetch: nodeFetch })
    ).rejects.toThrow(/不是 JSON/)
    await expect(
      listModels({ provider: 'openai', model: '', baseUrl: base + '/nope', apiKey: 'k' }, { fetch: nodeFetch })
    ).rejects.toThrow(/AI_MODEL.*404/)
    await expect(
      listModels({ provider: 'openai', model: '', baseUrl: 'http://127.0.0.1:1/v1' }, { fetch: nodeFetch })
    ).rejects.toThrow(/AI_NET.*127\.0\.0\.1:1/)
  })

  it('tests connections without calling a model', async () => {
    const r = await testConnection(
      { provider: 'openrouter', model: 'z-ai/glm-5', baseUrl: base + '/or/api/v1', apiKey: 'sk-or-v1-test' },
      { fetch: nodeFetch }
    )
    expect(r.message).toBe('連線成功・可用模型 3 個・金鑰 sk-or-v1-abc…123・已使用 $1.50・剩餘額度 $8.50')
    expect(r.warning).toBeUndefined()
    expect(r.models).toHaveLength(3)

    const a = await testConnection({ provider: 'anthropic', model: 'claude-old', baseUrl: base, apiKey: 'sk-ant-test' }, { fetch: nodeFetch })
    expect(a.message).toBe('連線成功・可用模型 2 個')
    expect(a.warning).toContain('claude-old')

    // OpenRouter 的錯誤金鑰在 /key 就會被擋下
    await expect(
      testConnection({ provider: 'openrouter', model: '', baseUrl: base + '/or/api/v1', apiKey: 'sk-or-bad' }, { fetch: nodeFetch })
    ).rejects.toThrow(/AI_AUTH.*OpenRouter/)
    await expect(
      testConnection({ provider: 'openrouter', model: '', baseUrl: base + '/or/api/v1' }, { fetch: nodeFetch })
    ).rejects.toThrow(/AI_NOKEY/)
  })

  it('helpers', () => {
    expect(isChatModel('gpt-5-mini')).toBe(true)
    expect(isChatModel('qwen3:8b')).toBe(true)
    expect(isChatModel('nomic-embed-text:latest')).toBe(false)
    expect(isChatModel('models/text-embedding-004')).toBe(false)
    expect(isChatModel('gpt-4o-realtime-preview')).toBe(false)
    expect(perMillion('0.000003')).toBe(3)
    expect(perMillion('-1')).toBeUndefined()
    expect(perMillion(undefined)).toBeUndefined()
    expect(mostlyChinese('這是中文回覆，含 `npm install` 指令')).toBe(true)
    expect(mostlyChinese('I updated the auth module and ran tests.')).toBe(false)
    expect(clampInput('summary', 'a'.repeat(100_000)).length).toBeLessThan(91_000)
    // 追問的問題在最後，過長時要保留尾端
    const ask = clampInput('ask', 'x'.repeat(200_000) + '【問題】\n為什麼失敗？')
    expect(ask.length).toBeLessThan(111_000)
    expect(ask.endsWith('為什麼失敗？')).toBe(true)
  })
})

describe('transcript parsing', () => {
  it('extracts Claude Code / Codex / pi messages', () => {
    expect(extractMessage({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }, { type: 'tool_use', name: 'Edit' }] } })).toMatchObject({ role: 'assistant', text: 'Done.' })
    expect(extractMessage({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] } })).toBeNull()
    expect(extractMessage({ type: 'user', isMeta: true, message: { role: 'user', content: 'Caveat' } })).toBeNull()
    expect(extractMessage({ type: 'user', message: { role: 'user', content: '<command-name>/clear</command-name>' } })).toBeNull()
    expect(extractMessage({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Codex reply' }] } })).toMatchObject({ text: 'Codex reply' })
    expect(extractMessage({ type: 'event_msg', payload: { type: 'agent_message', message: 'Codex reply' } })).toMatchObject({ role: 'assistant' })
    expect(extractMessage({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'pi reply' }] } })).toMatchObject({ text: 'pi reply' })
    expect(extractMessage({ type: 'session_meta', payload: { cwd: '/x' } })).toBeNull()
  })

  it('parses JSONL incrementally and dedupes', () => {
    const lines = [
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'fix bug' }] } },
      { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Fixed it.' }] } },
      { type: 'event_msg', payload: { type: 'agent_message', message: 'Fixed it.' } }
    ]
    const buf = Buffer.from(lines.map((l) => JSON.stringify(l)).join('\n') + '\n{"partial":')
    const r = parseTranscript(buf, 0, true, 'k')
    expect(r.messages.map((m) => `${m.role}:${m.text}`)).toEqual(['user:fix bug', 'assistant:Fixed it.'])
    // 不完整的最後一行不會被消耗，下次會再讀
    expect(r.consumed).toBe(buf.lastIndexOf(0x0a) + 1)
    // 從檔案中段開始讀時丟掉第一行殘片
    const mid = parseTranscript(Buffer.from('tail-of-line"}\n' + JSON.stringify(lines[1]) + '\n'), 500, true, 'k')
    expect(mid.messages).toHaveLength(1)
    expect(mid.messages[0].id).toBe(`k:${500 + 15}`)
  })
})
