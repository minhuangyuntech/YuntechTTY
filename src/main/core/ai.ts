import type { AiProvider, AiTask } from '@shared/types'
import { YtError } from './errors'
export { mostlyChinese } from '@shared/text'

/** 精簡的 fetch 介面：Electron 主程序用 net.fetch（會套用系統 Proxy），測試時用 Node fetch */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }
) => Promise<{ ok: boolean; status: number; body: ReadableStream<Uint8Array> | null; text(): Promise<string> }>

export interface AiCallConfig {
  provider: AiProvider
  model: string
  baseUrl: string
  apiKey?: string
  /** remote-cli：在遠端執行的指令樣板，例如 claude -p */
  remoteCommand?: string
}

export interface AiCallOptions {
  fetch: FetchLike
  signal?: AbortSignal
  onDelta?(text: string): void
  /** remote-cli 用：在遠端執行指令，stdin 寫入內容，stdout 逐段回呼 */
  runRemote?(command: string, instruction: string, stdin: string, onOut: (s: string) => void, signal?: AbortSignal): Promise<string>
}

export const DEFAULT_ANTHROPIC_BASE = 'https://api.anthropic.com'
export const DEFAULT_OPENAI_BASE = 'https://api.openai.com/v1'

const TRANSLATE_SYSTEM = [
  '你是專業的軟體技術翻譯。請把使用者提供的文字（通常是 AI 程式碼代理的回覆或終端機輸出）翻譯成台灣慣用的繁體中文。',
  '規則：',
  '1. 只輸出譯文，不要加前言、說明或「以下是翻譯」之類的字。',
  '2. 保留原本的 Markdown 結構（標題、清單、表格、粗體）。',
  '3. 程式碼區塊、指令、檔案路徑、函式與變數名稱、錯誤訊息原文、URL 保持不變。',
  '4. 常見技術名詞（commit、branch、API、token…）可保留英文；較少見的詞在第一次出現時以括號附上原文。',
  '5. 已經是中文的部分改寫成台灣繁體中文用語即可。'
].join('\n')

const SUMMARY_SYSTEM = [
  '你是資深軟體工程師助理。請用台灣繁體中文，為使用者摘要以下 AI 程式碼代理的工作階段紀錄（或終端機輸出），讓沒有全程盯著畫面的人能在一分鐘內掌握狀況。',
  '請使用以下 Markdown 結構，每段用精簡的條列，沒有內容的段落寫「無」：',
  '## 目標',
  '## 已完成',
  '## 目前狀態',
  '## 待辦與下一步',
  '## 需要你注意或決定的事',
  '檔名、指令、錯誤訊息保持原文。只根據紀錄內容回答，不要臆測或捏造。'
].join('\n')

export function systemPrompt(task: AiTask): string {
  return task === 'translate' ? TRANSLATE_SYSTEM : SUMMARY_SYSTEM
}

export const MAX_INPUT_CHARS: Record<AiTask, number> = { translate: 24000, summary: 90000 }

/** 超過長度時保留尾端（摘要較重視最近的內容）或開頭（翻譯） */
export function clampInput(task: AiTask, text: string): string {
  const max = MAX_INPUT_CHARS[task]
  if (text.length <= max) return text
  return task === 'summary'
    ? '（前面內容過長已省略）\n…\n' + text.slice(text.length - max)
    : text.slice(0, max) + '\n…\n（後續內容過長已省略）'
}

async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event?: string; data: string }> {
  const reader = body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  let event: string | undefined
  let data: string[] = []
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '')
        buf = buf.slice(nl + 1)
        if (line === '') {
          if (data.length) yield { event, data: data.join('\n') }
          event = undefined
          data = []
        } else if (line.startsWith('event:')) event = line.slice(6).trim()
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
      }
    }
    if (data.length) yield { event, data: data.join('\n') }
  } finally {
    reader.releaseLock()
  }
}

function apiError(status: number, raw: string, provider: string): YtError {
  let msg = raw.slice(0, 400)
  try {
    const j = JSON.parse(raw) as { error?: { message?: string } | string; message?: string }
    msg = (typeof j.error === 'string' ? j.error : j.error?.message) ?? j.message ?? msg
  } catch {
    /* 非 JSON */
  }
  if (status === 401 || status === 403) return new YtError('AI_AUTH', `${provider} 驗證失敗（${status}）：請確認 API Key 是否正確。${msg}`)
  if (status === 404) return new YtError('AI_MODEL', `${provider} 找不到模型或端點（404）：請確認模型名稱與 Base URL。${msg}`)
  if (status === 429) return new YtError('AI_RATE', `${provider} 請求過多或額度不足（429）：${msg}`)
  return new YtError('AI_ERROR', `${provider} 回應錯誤（${status}）：${msg}`)
}

function joinUrl(base: string, p: string): string {
  return base.replace(/\/+$/, '') + p
}

async function callAnthropic(cfg: AiCallConfig, system: string, user: string, maxTokens: number, o: AiCallOptions): Promise<string> {
  if (!cfg.apiKey) throw new YtError('AI_NOKEY', '尚未設定 Anthropic API Key（設定 → AI 翻譯與摘要）')
  const res = await o.fetch(joinUrl(cfg.baseUrl || DEFAULT_ANTHROPIC_BASE, '/v1/messages'), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': cfg.apiKey,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: cfg.model,
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: user }],
      stream: true
    }),
    signal: o.signal
  })
  if (!res.ok || !res.body) throw apiError(res.status, await res.text().catch(() => ''), 'Anthropic')
  let out = ''
  for await (const ev of sseEvents(res.body)) {
    let j: { type?: string; delta?: { type?: string; text?: string }; error?: { message?: string } }
    try {
      j = JSON.parse(ev.data)
    } catch {
      continue
    }
    if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta' && j.delta.text) {
      out += j.delta.text
      o.onDelta?.(j.delta.text)
    } else if (j.type === 'error') throw new YtError('AI_ERROR', `Anthropic：${j.error?.message ?? '未知錯誤'}`)
  }
  return out
}

async function callOpenAi(cfg: AiCallConfig, system: string, user: string, o: AiCallOptions): Promise<string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`
  const base = cfg.baseUrl || DEFAULT_OPENAI_BASE
  if (!cfg.apiKey && !/localhost|127\.0\.0\.1|\[::1\]/.test(base))
    throw new YtError('AI_NOKEY', '尚未設定 API Key（設定 → AI 翻譯與摘要）')
  if (!cfg.model) throw new YtError('AI_MODEL', '請先在設定中填寫模型名稱')
  const res = await o.fetch(joinUrl(base, '/chat/completions'), {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: cfg.model,
      stream: true,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ]
    }),
    signal: o.signal
  })
  if (!res.ok || !res.body) throw apiError(res.status, await res.text().catch(() => ''), 'API')
  let out = ''
  for await (const ev of sseEvents(res.body)) {
    if (ev.data === '[DONE]') break
    let j: { choices?: { delta?: { content?: string } }[]; error?: { message?: string } }
    try {
      j = JSON.parse(ev.data)
    } catch {
      continue
    }
    if (j.error) throw new YtError('AI_ERROR', j.error.message ?? '未知錯誤')
    const t = j.choices?.[0]?.delta?.content
    if (t) {
      out += t
      o.onDelta?.(t)
    }
  }
  return out
}

/** 執行翻譯或摘要；回傳完整文字，過程中以 onDelta 串流 */
export async function runAiTask(cfg: AiCallConfig, task: AiTask, text: string, o: AiCallOptions): Promise<string> {
  const system = systemPrompt(task)
  const input = clampInput(task, text)
  const maxTokens = task === 'translate' ? 8192 : 3000
  if (cfg.provider === 'anthropic') return callAnthropic(cfg, system, input, maxTokens, o)
  if (cfg.provider === 'openai') return callOpenAi(cfg, system, input, o)
  if (!o.runRemote) throw new YtError('AI_ERROR', '遠端代理模式需要先連線')
  const instruction = `${system}\n\n要處理的內容由標準輸入提供。`
  return o.runRemote(cfg.remoteCommand || 'claude -p', instruction, input, (s) => o.onDelta?.(s), o.signal)
}
