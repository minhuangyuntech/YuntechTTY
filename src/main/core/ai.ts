import type { AiModelInfo, AiProvider, AiTask } from '@shared/types'
import { YtError } from './errors'
import { AI_OUTPUT_LANG, getLang, t as tt, tIn, tk, type Lang } from '@shared/i18n'
export { mostlyChinese } from '@shared/text'

/** 精簡的 fetch 介面：Electron 主程序用 net.fetch（會套用系統 Proxy），測試時用 Node fetch */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }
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
export const DEFAULT_OPENROUTER_BASE = 'https://openrouter.ai/api/v1'

/** OpenRouter 建議的應用程式識別標頭（用於其排行與用量統計，非必要） */
export const OPENROUTER_HEADERS: Record<string, string> = {
  'HTTP-Referer': 'https://github.com/minhuangyuntech/YuntechTTY',
  'X-OpenRouter-Title': 'YuntechTTY',
  'X-Title': 'YuntechTTY'
}

const PROVIDER_LABEL: Record<AiProvider, string> = {
  anthropic: 'Anthropic',
  openrouter: 'OpenRouter',
  openai: 'API',
  'remote-cli': tk('遠端代理')
}

const providerLabel = (p: AiProvider): string => tt(PROVIDER_LABEL[p])

function isLocal(url: string): boolean {
  return /\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(url)
}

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

const ASK_SYSTEM = [
  '你是資深軟體工程師助理。使用者正在查看一段 AI 程式碼代理的工作階段紀錄（或終端機輸出），可能已看過摘要，現在要追問細節。',
  '請用台灣繁體中文回答最後的【問題】，可參考提供的【工作階段紀錄】、【摘要】與【先前的問答】。',
  '規則：',
  '1. 只根據提供的內容回答；紀錄中找不到答案時，直接說明找不到，不要臆測或捏造。',
  '2. 先給結論，再補充依據；檔名、指令、錯誤訊息保持原文。',
  '3. 使用精簡的 Markdown；需要指令時放在程式碼區塊中。'
].join('\n')

const SUGGEST_SYSTEM = [
  '你是 Linux 與 Python 專家助理。使用者會用中文描述想完成的事，並附上遠端主機的環境資訊，請給出最合適、可直接使用的指令。',
  '只輸出一個 JSON 物件，不要加任何其他文字或程式碼框，格式如下：',
  '{"commands":[{"title":"簡短標題","command":"完整指令","kind":"shell 或 python","explanation":"用台灣繁體中文逐一說明各參數與管線的作用，可用 Markdown 條列","risk":"safe、caution 或 danger","sudo":true 或 false}],"notes":"補充說明，沒有就用空字串"}',
  '規則：',
  '1. 提供 1～3 個方案，最推薦的放在第一個；方案之間要有實質差異（例如不同工具或做法），不要只改一個參數。',
  '2. kind=shell 的 command 必須能直接在 bash 執行，可用管線與 &&；kind=python 時 command 是完整、可直接執行的 Python 3 程式碼（含 import）。',
  '3. 會刪除或覆寫資料、變更系統設定、需要 root 或會中斷服務的指令，risk 要設為 caution 或 danger，並在 explanation 說明風險，以及如何先安全預覽（例如先不加 -delete 執行一次）。',
  '4. 需要使用者自行替換的部分用 <中文說明> 標示，例如 <檔名>。',
  '5. 依環境資訊選用存在的工具（套件管理器、python3 或 python、是否有 conda）；不確定時優先使用 POSIX／GNU 基本工具與 Python 標準函式庫。'
].join('\n')

const EXPLAIN_SYSTEM = [
  '你是 Linux 與 Python 教學助理。請用台灣繁體中文解釋使用者提供的指令或程式碼，使用以下 Markdown 結構：',
  '## 一句話說明',
  '## 逐段說明（每個參數、選項、管線或程式區塊各一條）',
  '## 執行結果與注意事項（若有刪除、覆寫、需要 root 等風險，請明確警告）',
  '## 相關範例（1～3 個常見變化，放在程式碼區塊中）',
  '指令與參數保持原文。'
].join('\n')

const DOC_SYSTEM = [
  '以下是某個 Linux 指令或 Python 模組在使用者主機上的說明文件（man page、--help 或 pydoc）。請用台灣繁體中文整理出實用重點，使用以下 Markdown 結構：',
  '## 用途',
  '## 最常用的選項或函式（條列，選項名稱保持原文）',
  '## 常見範例（放在程式碼區塊中，並附一句說明）',
  '## 注意事項',
  '不要逐字翻譯整份文件，只根據文件內容回答。'
].join('\n')

const ERROR_SYSTEM = [
  '以下是使用者終端機最近的輸出。請用台灣繁體中文找出錯誤或問題，使用以下 Markdown 結構：',
  '## 發生什麼事',
  '## 可能原因（依可能性排序）',
  '## 建議解決步驟（附可直接執行的指令，每個指令放在獨立的程式碼區塊；需要 sudo 或有風險的指令要特別標註）',
  '若輸出中沒有明顯錯誤，請簡短說明目前狀態即可。只根據輸出內容判斷，不確定時要說明。'
].join('\n')

const SYSTEMS: Record<AiTask, string> = {
  translate: TRANSLATE_SYSTEM,
  summary: SUMMARY_SYSTEM,
  ask: ASK_SYSTEM,
  suggest: SUGGEST_SYSTEM,
  explain: EXPLAIN_SYSTEM,
  doc: DOC_SYSTEM,
  error: ERROR_SYSTEM
}

// 其他介面語言：說明用英文寫給模型，回覆語言與 Markdown 標題依介面語言（標題文字在 locales 中翻譯）
const HEAD = {
  goal: tk('目標'),
  done: tk('已完成'),
  state: tk('目前狀態'),
  todo: tk('待辦與下一步'),
  attention: tk('需要你注意或決定的事'),
  none: tk('無'),
  oneLine: tk('一句話說明'),
  stepByStep: tk('逐段說明（每個參數、選項、管線或程式區塊各一條）'),
  result: tk('執行結果與注意事項（若有刪除、覆寫、需要 root 等風險，請明確警告）'),
  examples: tk('相關範例（1～3 個常見變化，放在程式碼區塊中）'),
  purpose: tk('用途'),
  options: tk('最常用的選項或函式（條列，選項名稱保持原文）'),
  docExamples: tk('常見範例（放在程式碼區塊中，並附一句說明）'),
  caveats: tk('注意事項'),
  what: tk('發生什麼事'),
  causes: tk('可能原因（依可能性排序）'),
  fix: tk('建議解決步驟（附可直接執行的指令，每個指令放在獨立的程式碼區塊；需要 sudo 或有風險的指令要特別標註）'),
  file: tk('檔名')
}

function localizedPrompt(task: AiTask, lang: Exclude<Lang, 'zh-TW'>): string {
  const L = AI_OUTPUT_LANG[lang]
  const h = (k: keyof typeof HEAD): string => '## ' + tIn(lang, HEAD[k])
  switch (task) {
    case 'translate':
      return [
        `You are a professional translator of software and technical text. Translate the user's text (usually replies from an AI coding agent or terminal output) into ${L}.`,
        'Rules:',
        '1. Output only the translation. Do not add a preamble, notes or phrases such as "Here is the translation".',
        '2. Keep the original Markdown structure (headings, lists, tables, bold).',
        '3. Leave code blocks, commands, file paths, function and variable names, original error messages and URLs unchanged.',
        '4. Common technical terms (commit, branch, API, token…) may stay in English; for less common terms, add the original in parentheses the first time they appear.',
        `5. Text that is already in ${L} only needs natural wording; do not translate it again.`
      ].join('\n')
    case 'summary':
      return [
        `You are an assistant to a senior software engineer. Write in ${L}. Summarize the following AI coding agent session log (or terminal output) so that someone who was not watching can understand the situation within one minute.`,
        `Use the Markdown structure below with short bullet points in each section; write "${tIn(lang, HEAD.none)}" in a section that has nothing to report:`,
        h('goal'),
        h('done'),
        h('state'),
        h('todo'),
        h('attention'),
        'Keep file names, commands and error messages in their original form. Answer only from the log; do not guess or invent anything.'
      ].join('\n')
    case 'ask':
      return [
        'You are an assistant to a senior software engineer. The user is reviewing an AI coding agent session log (or terminal output), may have read a summary of it, and now asks follow-up questions.',
        `Answer the final question in ${L}. You may use the session log, the summary and the earlier questions and answers provided with it.`,
        'Rules:',
        '1. Answer only from the provided material. If the log does not contain the answer, say so plainly; do not guess or invent anything.',
        '2. Give the conclusion first, then the supporting details. Keep file names, commands and error messages in their original form.',
        '3. Use concise Markdown; put commands in code blocks.'
      ].join('\n')
    case 'suggest':
      return [
        'You are an expert Linux and Python assistant. The user describes what they want to do and includes information about the remote host. Give the most suitable commands that can be used directly.',
        'Output exactly one JSON object and nothing else (no extra text, no code fences), in this format:',
        `{"commands":[{"title":"short title in ${L}","command":"the full command","kind":"shell or python","explanation":"in ${L}, explain each argument and pipeline step; Markdown bullets are fine","risk":"safe, caution or danger","sudo":true or false}],"notes":"extra notes in ${L}, or an empty string"}`,
        'Rules:',
        '1. Give 1 to 3 options with the most recommended first. Options must differ meaningfully (for example a different tool or approach), not just one changed flag.',
        '2. For kind=shell the command must run directly in bash (pipes and && are fine). For kind=python the command is complete, directly runnable Python 3 code including imports.',
        '3. Commands that delete or overwrite data, change system settings, need root or interrupt services must have risk caution or danger; explain the risk in the explanation and how to preview safely first (for example run once without -delete).',
        `4. Mark parts the user must replace as <description in ${L}>, for example <${tIn(lang, HEAD.file)}>.`,
        '5. Use tools that exist according to the environment information (package manager, python3 or python, conda or not). When unsure, prefer basic POSIX/GNU tools and the Python standard library.'
      ].join('\n')
    case 'explain':
      return [
        `You are a Linux and Python teaching assistant. Explain the command or code the user provides, in ${L}, using this Markdown structure:`,
        h('oneLine'),
        h('stepByStep'),
        h('result'),
        h('examples'),
        'Keep commands and arguments in their original form.'
      ].join('\n')
    case 'doc':
      return [
        `Below is the documentation of a Linux command or Python module from the user's host (man page, --help or pydoc). Summarize the practical essentials in ${L}, using this Markdown structure:`,
        h('purpose'),
        h('options'),
        h('docExamples'),
        h('caveats'),
        'Do not translate the whole document word for word. Answer only from the document.'
      ].join('\n')
    case 'error':
      return [
        `Below is the recent output of the user's terminal. In ${L}, find the error or problem, using this Markdown structure:`,
        h('what'),
        h('causes'),
        h('fix'),
        'If the output shows no obvious error, briefly describe the current state instead. Judge only from the output, and say so when you are unsure.'
      ].join('\n')
  }
}

/** AI 的系統提示詞；回覆語言跟著介面語言 */
export function systemPrompt(task: AiTask, lang: Lang = getLang()): string {
  return lang === 'zh-TW' ? SYSTEMS[task] : localizedPrompt(task, lang)
}

export const MAX_INPUT_CHARS: Record<AiTask, number> = {
  translate: 24000,
  summary: 90000,
  ask: 110000,
  suggest: 8000,
  explain: 20000,
  doc: 60000,
  error: 30000
}

const MAX_OUTPUT_TOKENS: Record<AiTask, number> = {
  translate: 8192,
  summary: 3000,
  ask: 3000,
  suggest: 3000,
  explain: 3000,
  doc: 3000,
  error: 3000
}

/** 超過長度時保留尾端（摘要、追問、錯誤分析較重視最近的內容，追問的問題也在最後）或開頭（其他） */
export function clampInput(task: AiTask, text: string): string {
  const max = MAX_INPUT_CHARS[task]
  if (text.length <= max) return text
  return task === 'summary' || task === 'ask' || task === 'error'
    ? tt('（前面內容過長已省略）\n…\n') + text.slice(text.length - max)
    : text.slice(0, max) + tt('\n…\n（後續內容過長已省略）')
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
  if (status === 401 || status === 403) return new YtError('AI_AUTH', tt('{provider} 驗證失敗（{status}）：請確認 API Key 是否正確。{msg}', { provider, status, msg }))
  if (status === 404) return new YtError('AI_MODEL', tt('{provider} 找不到模型或端點（404）：請確認模型名稱與 Base URL。{msg}', { provider, msg }))
  if (status === 429) return new YtError('AI_RATE', tt('{provider} 請求過多或額度不足（429）：{msg}', { provider, msg }))
  return new YtError('AI_ERROR', tt('{provider} 回應錯誤（{status}）：{msg}', { provider, status, msg }))
}

function joinUrl(base: string, p: string): string {
  return base.replace(/\/+$/, '') + p
}

async function callAnthropic(cfg: AiCallConfig, system: string, user: string, maxTokens: number, o: AiCallOptions): Promise<string> {
  requireKey(cfg)
  if (!cfg.model) throw new YtError('AI_MODEL', tt('請先在設定中選擇模型（可按「載入可用模型」）'))
  const res = await o.fetch(joinUrl(baseOf(cfg), '/v1/messages'), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': cfg.apiKey!,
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
    } else if (j.type === 'error') throw new YtError('AI_ERROR', `Anthropic：${j.error?.message ?? tt('未知錯誤')}`)
  }
  return out
}

/** OpenAI 相容 API 的請求標頭（OpenRouter 另加識別標頭） */
function openAiHeaders(cfg: AiCallConfig): Record<string, string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`
  if (cfg.provider === 'openrouter') Object.assign(headers, OPENROUTER_HEADERS)
  return headers
}

function baseOf(cfg: AiCallConfig): string {
  const base =
    cfg.provider === 'anthropic'
      ? cfg.baseUrl || DEFAULT_ANTHROPIC_BASE
      : cfg.provider === 'openrouter'
        ? cfg.baseUrl || DEFAULT_OPENROUTER_BASE
        : cfg.baseUrl || DEFAULT_OPENAI_BASE
  // API Key 不能以明文 http 送到其他電腦（本機的 Ollama／LM Studio 除外）
  if (cfg.apiKey && /^http:\/\//i.test(base.trim()) && !isLocal(base))
    throw new YtError('AI_INSECURE', tt('Base URL 使用未加密的 http://，API Key 會以明文傳送；請改用 https://（本機服務除外）'))
  return base
}

function requireKey(cfg: AiCallConfig): void {
  if (cfg.apiKey) return
  if (cfg.provider === 'openai' && isLocal(baseOf(cfg))) return
  const name = cfg.provider === 'anthropic' ? 'Anthropic ' : cfg.provider === 'openrouter' ? 'OpenRouter ' : ''
  throw new YtError('AI_NOKEY', tt('尚未設定 {name}API Key（設定 → AI 翻譯與摘要）', { name }))
}

async function callOpenAi(cfg: AiCallConfig, system: string, user: string, o: AiCallOptions): Promise<string> {
  requireKey(cfg)
  if (!cfg.model) throw new YtError('AI_MODEL', tt('請先在設定中選擇模型（可按「載入可用模型」）'))
  const res = await o.fetch(joinUrl(baseOf(cfg), '/chat/completions'), {
    method: 'POST',
    headers: openAiHeaders(cfg),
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
  if (!res.ok || !res.body) throw apiError(res.status, await res.text().catch(() => ''), providerLabel(cfg.provider))
  let out = ''
  for await (const ev of sseEvents(res.body)) {
    if (ev.data === '[DONE]') break
    let j: { choices?: { delta?: { content?: string } }[]; error?: { message?: string } }
    try {
      j = JSON.parse(ev.data)
    } catch {
      continue
    }
    if (j.error) throw new YtError('AI_ERROR', j.error.message ?? tt('未知錯誤'))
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
  const maxTokens = MAX_OUTPUT_TOKENS[task]
  if (cfg.provider === 'anthropic') return callAnthropic(cfg, system, input, maxTokens, o)
  if (cfg.provider === 'openai' || cfg.provider === 'openrouter') return callOpenAi(cfg, system, input, o)
  if (!o.runRemote) throw new YtError('AI_ERROR', tt('遠端代理模式需要先連線'))
  const instruction = tt('{system}\n\n要處理的內容由標準輸入提供。', { system })
  return o.runRemote(cfg.remoteCommand || 'claude -p', instruction, input, (s) => o.onDelta?.(s), o.signal)
}

// ---------------------------------------------------------------------------
// 模型清單與連線測試（不呼叫模型，不消耗 tokens）
// ---------------------------------------------------------------------------

/** OpenAI 等服務的 /models 會列出嵌入、語音、繪圖等無法對話的模型，載入清單時排除 */
const NON_CHAT = /(^|[-/_.:])(embed|embedding|text-embedding|tts|whisper|dall-e|davinci|babbage|moderation|transcribe|imagen|veo|sora|gpt-image|realtime|audio|rerank)([-/_.:]|\d|$)/i

export function isChatModel(id: string): boolean {
  return !NON_CHAT.test(id)
}

/** 每 token 美元（字串）→ 每百萬 tokens 美元；變動價格（負值）或無法解析時回傳 undefined */
export function perMillion(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  if (!Number.isFinite(n) || n < 0) return undefined
  return Math.round(n * 1e6 * 10000) / 10000
}

async function getJson(cfg: AiCallConfig, url: string, headers: Record<string, string>, o: { fetch: FetchLike; signal?: AbortSignal }): Promise<unknown> {
  let res: Awaited<ReturnType<FetchLike>>
  try {
    res = await o.fetch(url, { method: 'GET', headers, signal: o.signal })
  } catch (e) {
    if (o.signal?.aborted) throw new YtError('AI_TIMEOUT', tt('{v} 沒有回應（逾時）', { v: providerLabel(cfg.provider) }))
    const cause = (e as { cause?: { code?: string; message?: string } }).cause
    throw new YtError('AI_NET', tt('無法連線到 {host}：{v}', { host: new URL(url).host, v: cause?.code ?? cause?.message ?? (e as Error).message }))
  }
  const raw = await res.text().catch(() => '')
  if (!res.ok) throw apiError(res.status, raw, providerLabel(cfg.provider))
  try {
    return JSON.parse(raw)
  } catch {
    throw new YtError('AI_ERROR', tt('{v} 回應的不是 JSON，請確認 Base URL 是否正確：{raw}', { v: providerLabel(cfg.provider), raw: raw.slice(0, 120) }))
  }
}

interface RawModel {
  id?: string
  name?: string
  display_name?: string
  context_length?: number
  pricing?: { prompt?: string; completion?: string }
}

/** 取得可用模型清單：Anthropic /v1/models、OpenRouter /models、OpenAI 相容 /models */
export async function listModels(cfg: AiCallConfig, o: { fetch: FetchLike; signal?: AbortSignal }): Promise<AiModelInfo[]> {
  if (cfg.provider === 'remote-cli') return []
  const base = baseOf(cfg)
  if (cfg.provider === 'anthropic') {
    requireKey(cfg)
    const out: AiModelInfo[] = []
    let after = ''
    for (let page = 0; page < 10; page++) {
      const j = (await getJson(cfg, joinUrl(base, `/v1/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ''}`), {
        'x-api-key': cfg.apiKey!,
        'anthropic-version': '2023-06-01'
      }, o)) as { data?: RawModel[]; has_more?: boolean; last_id?: string }
      for (const m of j.data ?? []) if (m.id) out.push({ id: m.id, name: m.display_name })
      if (!j.has_more || !j.last_id) break
      after = j.last_id
    }
    // API 依發布時間由新到舊排列，保留原順序
    return out
  }
  // OpenRouter 的模型清單不需金鑰；OpenAI 相容服務通常需要
  if (cfg.provider === 'openai') requireKey(cfg)
  const headers = openAiHeaders(cfg)
  delete headers['content-type']
  const j = (await getJson(cfg, joinUrl(base, '/models'), headers, o)) as { data?: RawModel[]; models?: RawModel[] } | RawModel[]
  const list = Array.isArray(j) ? j : (j.data ?? j.models ?? [])
  const models: AiModelInfo[] = []
  const seen = new Set<string>()
  for (const m of list) {
    if (!m?.id || seen.has(m.id)) continue
    seen.add(m.id)
    if (cfg.provider === 'openai' && !isChatModel(m.id)) continue
    const info: AiModelInfo = { id: m.id }
    if (m.name && m.name !== m.id) info.name = m.name
    if (typeof m.context_length === 'number') info.contextLength = m.context_length
    if (m.pricing) {
      info.promptPrice = perMillion(m.pricing.prompt)
      info.completionPrice = perMillion(m.pricing.completion)
    }
    models.push(info)
  }
  return models.sort((a, b) => a.id.localeCompare(b.id))
}

export interface ConnectionReport {
  /** 一行說明，例如「連線成功・可用模型 312 個・剩餘額度 $4.20」 */
  message: string
  models: AiModelInfo[]
  /** 目前設定的模型不在清單中時的提醒 */
  warning?: string
}

function usd(n: number): string {
  return '$' + (n >= 100 ? n.toFixed(0) : n >= 1 ? n.toFixed(2) : n.toFixed(4).replace(/0+$/, '').replace(/\.$/, ''))
}

/**
 * 測試連線與金鑰：OpenRouter 先查 /key（模型清單不需金鑰，無法驗證金鑰），
 * 其他服務以需要驗證的 /models 端點測試。不呼叫模型，不會產生費用。
 */
export async function testConnection(cfg: AiCallConfig, o: { fetch: FetchLike; signal?: AbortSignal }): Promise<ConnectionReport> {
  if (cfg.provider === 'remote-cli') throw new YtError('AI_ERROR', tt('遠端代理模式請使用「測試翻譯」'))
  requireKey(cfg)
  const parts: string[] = [tt('連線成功')]
  if (cfg.provider === 'openrouter') {
    const headers = openAiHeaders(cfg)
    delete headers['content-type']
    const j = (await getJson(cfg, joinUrl(baseOf(cfg), '/key'), headers, o)) as {
      data?: { label?: string; usage?: number; limit?: number | null; limit_remaining?: number | null; is_free_tier?: boolean }
    }
    const d = j.data ?? {}
    if (d.label) parts.push(tt('金鑰 {label}', { label: d.label }))
    if (typeof d.usage === 'number') parts.push(tt('已使用 {usd}', { usd: usd(d.usage) }))
    if (typeof d.limit_remaining === 'number') parts.push(tt('剩餘額度 {usd}', { usd: usd(d.limit_remaining) }))
    else if (d.limit === null) parts.push(tt('金鑰無額度上限（依帳戶餘額）'))
    if (d.is_free_tier) parts.push(tt('免費方案（僅能使用免費模型，且有每日次數限制）'))
  }
  const models = await listModels(cfg, o)
  parts.splice(1, 0, tt('可用模型 {length} 個', { length: models.length }))
  let warning: string | undefined
  if (cfg.model && models.length && !models.some((m) => m.id === cfg.model))
    warning = tt('目前設定的模型「{model}」不在清單中，請從下拉選單重新選擇。', { model: cfg.model })
  else if (!cfg.model) warning = tt('尚未選擇模型，請從下拉選單選擇。')
  return { message: parts.join('・'), models, warning }
}

// ---------------------------------------------------------------------------
// 送出前遮蔽敏感資訊
// ---------------------------------------------------------------------------

const MASK = '[已遮蔽]'

/** 常見的金鑰與憑證格式（遮蔽整段） */
const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  /\bsk-ant-[A-Za-z0-9_-]{16,}/g,
  /\bsk-or-v1-[A-Za-z0-9]{16,}/g,
  /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bhf_[A-Za-z0-9]{30,}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g
]

/** password=…、TOKEN: … 這類「名稱＋值」只遮蔽值 */
const KEY_VALUE =
  /\b([A-Za-z0-9_.-]*(?:passw(?:or)?d|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret)[A-Za-z0-9_.-]*)(["']?\s*[:=]\s*)(["']?)([^\s"'`,;]{4,})/gi

/** 網址中的帳號密碼：scheme://user:pass@host */
const URL_CRED = /\b([a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)([^\s/@]+)(@)/gi

/**
 * 遮蔽要送給 AI 服務的文字中可能的機密：已知的密碼（登入、sudo）、常見 API Key／Token 格式、
 * 私鑰區塊、password=… 的值與網址中的密碼。回傳遮蔽後的文字與遮蔽次數。
 */
export function redactSecrets(text: string, known: (string | undefined)[] = []): { text: string; count: number } {
  let count = 0
  let out = text
  for (const k of new Set(known.filter((x): x is string => !!x && x.length >= 4))) {
    const parts = out.split(k)
    if (parts.length > 1) {
      count += parts.length - 1
      out = parts.join(MASK)
    }
  }
  for (const re of SECRET_PATTERNS)
    out = out.replace(re, () => {
      count++
      return MASK
    })
  out = out.replace(URL_CRED, (_m, a: string, _p: string, c: string) => {
    count++
    return `${a}${MASK}${c}`
  })
  out = out.replace(KEY_VALUE, (m, name: string, sep: string, q: string, v: string) => {
    if (v === MASK || v.startsWith('[已遮蔽')) return m
    // 程式碼中的變數參照（password = getPassword()、token: string）不是機密值
    if (/^[A-Za-z_$][\w$.]*\(?\)?$/.test(v) && /[a-z]/.test(v) && !/\d/.test(v) && v.length < 24) return m
    count++
    return `${name}${sep}${q}${MASK}`
  })
  return { text: out, count }
}
