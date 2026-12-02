import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { clampInput, mostlyChinese, runAiTask, type FetchLike } from '../src/main/core/ai'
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

  it('helpers', () => {
    expect(mostlyChinese('這是中文回覆，含 `npm install` 指令')).toBe(true)
    expect(mostlyChinese('I updated the auth module and ran tests.')).toBe(false)
    expect(clampInput('summary', 'a'.repeat(100_000)).length).toBeLessThan(91_000)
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
