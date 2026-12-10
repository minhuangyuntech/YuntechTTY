import type { AgentDef, Settings } from './types'
import { tk } from './i18n'

/** 內建 AI 程式碼代理。指令與安裝方式以各官方文件為準（2026-12）。 */
export const BUILTIN_AGENTS: AgentDef[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    command: 'claude',
    description: tk('Anthropic 的終端機程式碼代理'),
    builtin: true,
    docsUrl: 'https://code.claude.com/docs/zh-TW/setup',
    install: [
      { label: tk('官方安裝程式（建議）'), command: 'curl -fsSL https://claude.ai/install.sh | bash' },
      { label: tk('npm 全域安裝'), command: 'npm install -g @anthropic-ai/claude-code' }
    ],
    login: [
      {
        label: tk('啟動並登入'),
        command: 'claude',
        hint: tk('首次啟動會顯示登入網址：在本機瀏覽器開啟、登入後把授權碼貼回終端機（可用 AI 輸入框貼上）。')
      }
    ],
    argPresets: [
      { label: tk('接續上次對話'), args: '--continue' },
      { label: tk('選擇過去對話'), args: '--resume' }
    ]
  },
  {
    id: 'codex',
    name: 'OpenAI Codex CLI',
    command: 'codex',
    description: tk('OpenAI 的終端機程式碼代理'),
    builtin: true,
    docsUrl: 'https://developers.openai.com/codex/auth',
    install: [{ label: tk('npm 全域安裝'), command: 'npm install -g @openai/codex' }],
    login: [
      {
        label: tk('裝置碼登入（建議）'),
        command: 'codex login --device-auth',
        hint: tk('在本機瀏覽器開啟顯示的網址並輸入一次性代碼。需先在 ChatGPT 安全設定啟用裝置碼登入。')
      },
      {
        label: tk('透過 1455 埠轉送登入'),
        command: 'codex login',
        forwardPort: 1455,
        hint: tk('會自動建立 本機 1455 → 遠端 localhost:1455 轉送，再於本機瀏覽器開啟顯示的網址。')
      }
    ],
    argPresets: [{ label: tk('接續上次工作階段'), args: 'resume --last' }]
  },
  {
    id: 'pi',
    name: 'pi coding agent',
    command: 'pi',
    description: tk('極簡、可擴充的終端機程式碼代理（pi.dev）'),
    builtin: true,
    docsUrl: 'https://pi.dev',
    install: [
      { label: tk('官方安裝程式'), command: 'curl -fsSL https://pi.dev/install.sh | sh' },
      { label: tk('npm 全域安裝'), command: 'npm install -g --ignore-scripts @earendil-works/pi-coding-agent' }
    ],
    login: [
      {
        label: tk('啟動後輸入 /login'),
        command: 'pi',
        hint: tk('在 pi 中輸入 /login 以訂閱帳號登入，或事先設定 ANTHROPIC_API_KEY 等 API 金鑰環境變數。')
      }
    ],
    argPresets: [{ label: tk('接續上次對話'), args: '--continue' }]
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    command: 'gemini',
    description: tk('Google 的終端機 AI 代理'),
    builtin: true,
    docsUrl: 'https://github.com/google-gemini/gemini-cli',
    install: [{ label: tk('npm 全域安裝'), command: 'npm install -g @google/gemini-cli' }]
  }
]

export function allAgents(settings: Pick<Settings, 'customAgents'>): AgentDef[] {
  return [...BUILTIN_AGENTS, ...(settings.customAgents ?? [])]
}

/** 左側面板與 AI 助理的文字大小（px）：上下限與原始大小 */
export const UI_FONT = { min: 10, max: 24, base: 13 } as const

/** 把輸入值限制在文字大小的範圍內；無效值回到原始大小 */
export function clampUiFont(n: number): number {
  if (!Number.isFinite(n)) return UI_FONT.base
  return Math.min(UI_FONT.max, Math.max(UI_FONT.min, Math.round(n)))
}

export const DEFAULT_SETTINGS: Settings = {
  lang: 'auto',
  theme: 'dark',
  sideFontSize: 13,
  aiFontSize: 13,
  termFontFamily:
    "'Cascadia Mono', 'Cascadia Code', Consolas, 'JetBrains Mono', Menlo, 'DejaVu Sans Mono', 'Noto Sans Mono CJK TC', 'Microsoft JhengHei', monospace",
  termFontSize: 14,
  termScrollback: 10000,
  termCursorStyle: 'block',
  termCursorBlink: true,
  copyOnSelect: false,
  osc52Clipboard: true,
  rightClickPaste: true,
  shiftEnter: 'esc-cr',
  editorFontSize: 14,
  editorWordWrap: false,
  editorMinimap: true,
  agentUseTmux: true,
  sudoAutoFillRoot: true,
  fallbackEncoding: 'big5',
  customAgents: [],
  showHiddenFiles: false,
  ai: {
    provider: 'anthropic',
    anthropicModel: 'claude-haiku-5-5',
    anthropicBaseUrl: '',
    openrouterModel: '',
    openrouterBaseUrl: 'https://openrouter.ai/api/v1',
    openaiModel: '',
    openaiBaseUrl: 'https://api.openai.com/v1',
    remoteCommand: 'claude -p',
    autoTranslateDefault: false,
    redactSecrets: true
  },
  x11: { display: '', xauthority: '', autoStart: true }
}
