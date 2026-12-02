import { createHash } from 'node:crypto'
import { shq } from '@shared/shell'
import type { TranscriptCursor, TranscriptMessage, TranscriptRead } from '@shared/types'
import type { SshConnection } from './connection'

/**
 * 讀取遠端 AI 代理的工作階段紀錄（JSONL），取出「乾淨」的回覆文字，
 * 不必從 TUI 畫面（含框線、動畫、重繪）擷取。
 *   Claude Code：~/.claude/projects/<cwd 編碼>/*.jsonl
 *   Codex CLI ：~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl
 *   pi        ：~/.pi/agent/sessions/<cwd 編碼>/*.jsonl
 * 各代理格式不同且可能改版，因此用寬鬆的通用解析，並以 cwd 比對找出對應的紀錄檔。
 */
interface Locator {
  root: string
  pattern: string
  depth: number
  preferDir?(cwd: string): string
}

export const TRANSCRIPT_LOCATORS: Record<string, Locator> = {
  claude: { root: '.claude/projects', pattern: '*.jsonl', depth: 2, preferDir: (cwd) => cwd.replace(/[^A-Za-z0-9-]/g, '-') },
  codex: { root: '.codex/sessions', pattern: 'rollout-*.jsonl', depth: 4 },
  pi: { root: '.pi/agent/sessions', pattern: '*.jsonl', depth: 2 }
}

export function supportsTranscript(agentId?: string): boolean {
  return !!agentId && agentId in TRANSCRIPT_LOCATORS
}

const MAX_READ = 400_000

const SCRIPT = `
ROOT="$HOME/$1"; DEPTH="$2"; PAT="$3"; PREF="$4"; CWD="$5"; PREVF="$6"; PREVO="$7"; MAX="$8"; ENC="$9"
f=""
if [ -n "$PREF" ] && [ -d "$ROOT/$PREF" ]; then f=$(ls -1t "$ROOT/$PREF"/*.jsonl 2>/dev/null | head -n 1); fi
if [ -z "$f" ]; then
  list=$(find "$ROOT" -maxdepth "$DEPTH" -type f -name "$PAT" -printf '%T@\\t%p\\n' 2>/dev/null | sort -rn | head -n 20 | cut -f2-)
  [ -z "$list" ] && list=$(ls -1t "$ROOT"/*/$PAT "$ROOT"/*/*/*/$PAT 2>/dev/null | head -n 20)
  if [ -n "$CWD" ]; then
    # 已知工作目錄：只接受路徑或內容與該目錄相符的紀錄，避免誤讀其他專案
    f=$(printf '%s\\n' "$list" | while IFS= read -r c; do
      [ -z "$c" ] && continue
      case "$c" in */"$ENC"/*) printf '%s' "$c"; break;; esac
      head -c 16000 "$c" | grep -qF -- "\\"$CWD\\"" && { printf '%s' "$c"; break; }
    done)
  else
    f=$(printf '%s\\n' "$list" | head -n 1)
  fi
fi
[ -z "$f" ] && { echo "__YT_NONE__"; exit 0; }
size=$(wc -c < "$f" | tr -d ' ')
if [ "$f" = "$PREVF" ] && [ "$PREVO" -le "$size" ] 2>/dev/null; then start=$PREVO; else start=$(( size > MAX ? size - MAX : 0 )); fi
printf '__YT_FILE__%s\\n__YT_START__%s\\n__YT_DATA__\\n' "$f" "$start"
tail -c +$((start + 1)) "$f" | head -c "$MAX"
`

type Json = Record<string, unknown>

function contentText(c: unknown): string {
  if (typeof c === 'string') return c
  if (!Array.isArray(c)) return ''
  return c
    .map((it) => {
      const o = it as Json
      const t = o?.type
      if ((t === 'text' || t === 'output_text' || t === 'input_text') && typeof o.text === 'string') return o.text
      return ''
    })
    .filter(Boolean)
    .join('\n\n')
}

/** 從一行 JSON 中盡可能取出 user／assistant 文字訊息 */
export function extractMessage(obj: Json): { role: 'user' | 'assistant'; text: string; ts?: number } | null {
  if (!obj || typeof obj !== 'object') return null
  if (obj.isSidechain === true || obj.isMeta === true) return null
  const ts = typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) || undefined : undefined
  const pick = (role: unknown, content: unknown): { role: 'user' | 'assistant'; text: string; ts?: number } | null => {
    if (role !== 'user' && role !== 'assistant') return null
    const text = contentText(content).trim()
    if (!text) return null
    // 排除系統注入內容，例如 <environment_context>、<command-name>、<system-reminder>
    if (role === 'user' && /^<[a-z_-]+[\s>]/i.test(text)) return null
    return { role, text, ts }
  }
  const msg = obj.message as Json | undefined
  if (msg && typeof msg === 'object' && 'role' in msg) return pick(msg.role, msg.content)
  const payload = obj.payload as Json | undefined
  if (payload && typeof payload === 'object') {
    if (payload.type === 'message') return pick(payload.role, payload.content)
    if (payload.type === 'agent_message' && typeof payload.message === 'string')
      return pick('assistant', payload.message)
    if (payload.type === 'user_message' && typeof payload.message === 'string') return pick('user', payload.message)
    return null
  }
  if ('role' in obj && 'content' in obj) return pick(obj.role, obj.content)
  return null
}

export function parseTranscript(data: Buffer, startOffset: number, fresh: boolean, fileKey: string): { messages: TranscriptMessage[]; consumed: number } {
  let pos = 0
  // 從檔案中段開始讀時，丟掉第一個不完整的行
  if (fresh && startOffset > 0) {
    const nl = data.indexOf(0x0a)
    pos = nl < 0 ? data.length : nl + 1
  }
  const lastNl = data.lastIndexOf(0x0a)
  const end = lastNl < 0 ? pos : lastNl + 1
  const messages: TranscriptMessage[] = []
  let lineStart = pos
  while (lineStart < end) {
    let nl = data.indexOf(0x0a, lineStart)
    if (nl < 0 || nl >= end) nl = end - 1
    const line = data.subarray(lineStart, nl).toString('utf8').trim()
    const offset = startOffset + lineStart
    lineStart = nl + 1
    if (!line) continue
    let obj: Json
    try {
      obj = JSON.parse(line) as Json
    } catch {
      continue
    }
    const m = extractMessage(obj)
    if (!m) continue
    const prev = messages[messages.length - 1]
    // Codex 會同時記錄 response_item 與 event_msg，內容相同者合併
    if (prev && prev.role === m.role && prev.text === m.text) continue
    messages.push({ id: `${fileKey}:${offset}`, role: m.role, text: m.text, ts: m.ts })
  }
  return { messages, consumed: end }
}

export async function readTranscript(
  conn: SshConnection,
  agentId: string,
  cwd: string,
  cursor?: TranscriptCursor | null
): Promise<TranscriptRead> {
  const loc = TRANSCRIPT_LOCATORS[agentId]
  if (!loc) return { file: null, messages: [], cursor: null, fresh: true }
  const args = [
    loc.root,
    String(loc.depth),
    loc.pattern,
    cwd && loc.preferDir ? loc.preferDir(cwd) : '',
    cwd ? JSON.stringify(cwd).slice(1, -1) : '',
    cursor?.file ?? '',
    String(cursor?.offset ?? 0),
    String(MAX_READ),
    // 以目錄名稱編碼 cwd 的代理（例如 /home/a/proj → -home-a-proj），路徑本身就能比對
    cwd ? cwd.replace(/[^A-Za-z0-9]/g, '-') : ''
  ]
  const r = await conn.exec(`sh -c ${shq(SCRIPT)} _ ${args.map(shq).join(' ')}`, { timeoutMs: 20000, maxBytes: MAX_READ + 4096 })
  const out = r.stdout
  if (out.subarray(0, 12).toString() === '__YT_NONE__\n' || !out.length) return { file: null, messages: [], cursor: null, fresh: true }
  const marker = Buffer.from('__YT_DATA__\n')
  const idx = out.indexOf(marker)
  if (idx < 0) return { file: null, messages: [], cursor: null, fresh: true }
  const header = out.subarray(0, idx).toString('utf8')
  const file = /__YT_FILE__(.*)/.exec(header)?.[1] ?? ''
  const start = Number(/__YT_START__(\d+)/.exec(header)?.[1] ?? 0)
  const fresh = !cursor || cursor.file !== file || cursor.offset !== start
  const data = out.subarray(idx + marker.length)
  const key = createHash('sha1').update(file).digest('hex').slice(0, 8)
  const { messages, consumed } = parseTranscript(data, start, fresh, key)
  return { file, messages, cursor: { file, offset: start + consumed }, fresh }
}

const TMUX_PATH = 'PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.local/bin"'

/** 擷取 tmux 工作階段的畫面與捲動歷史（純文字，已合併自動換行） */
export async function tmuxCapture(conn: SshConnection, session: string, lines = 400): Promise<string> {
  const r = await conn.execText(`${TMUX_PATH} tmux capture-pane -p -J -S -${Math.max(50, Math.min(5000, lines))} -t ${shq('=' + session + ':')}`, 15000)
  return r.stdout.replace(/\s+$/g, '')
}

/** tmux 工作階段目前的工作目錄（接回既有工作階段時用來找對應的紀錄檔） */
export async function tmuxCwd(conn: SshConnection, session: string): Promise<string> {
  const r = await conn.execText(`${TMUX_PATH} tmux display-message -p -t ${shq('=' + session + ':')} '#{pane_current_path}'`, 10000)
  return r.stdout.trim()
}
