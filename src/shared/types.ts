// 主程序與介面共用的型別定義

export type AuthMethod = 'auto' | 'password' | 'key' | 'agent'

export interface PortForwardSpec {
  id: string
  localPort: number
  remoteHost: string
  remotePort: number
  label?: string
  /** 連線建立後自動啟動 */
  autoStart?: boolean
}

/** 給介面看的連線設定（不含任何密碼明文或密文） */
export interface Profile {
  id: string
  name: string
  host: string
  port: number
  username: string
  auth: AuthMethod
  keyPath?: string
  hasPassword: boolean
  hasPassphrase: boolean
  hasSudoPassword: boolean
  /** sudo 時預設先試登入密碼 */
  sudoUseLoginPassword: boolean
  /** 預設遠端工作目錄（檔案管理員、AI 代理） */
  remoteDir?: string
  /** 開啟終端機後自動執行的指令 */
  startupCommand?: string
  /** 顏色標籤，例如正式機用紅色 */
  color?: string
  keepaliveSec?: number
  /** 跳板主機（ProxyJump），填另一個連線設定的 id */
  jumpProfileId?: string
  forwards?: PortForwardSpec[]
  group?: string
  createdAt: number
  lastUsedAt?: number
}

/** 介面送來的儲存資料；secret 欄位：字串=設定、null=清除、undefined=不變 */
export interface ProfileInput {
  id?: string
  name: string
  host: string
  port: number
  username: string
  auth: AuthMethod
  keyPath?: string
  sudoUseLoginPassword?: boolean
  remoteDir?: string
  startupCommand?: string
  color?: string
  keepaliveSec?: number
  jumpProfileId?: string
  forwards?: PortForwardSpec[]
  group?: string
  password?: string | null
  passphrase?: string | null
  sudoPassword?: string | null
}

export type ConnStatus = 'connecting' | 'connected' | 'disconnected' | 'error'

export interface ConnInfo {
  id: string
  profileId: string
  title: string
  host: string
  port: number
  username: string
  status: ConnStatus
  error?: string
  homeDir?: string
  sudoCached: boolean
  color?: string
}

export type FileType = 'file' | 'dir' | 'link' | 'other'

export interface FileEntry {
  name: string
  path: string
  type: FileType
  /** 符號連結指向的類型 */
  linkTarget?: 'file' | 'dir' | 'broken'
  size: number
  /** 毫秒 */
  mtime: number
  /** 權限位元（不含檔案類型），例如 0o644 */
  mode: number
  owner?: string
  group?: string
}

export interface FileReadResult {
  content: string
  encoding: string
  size: number
  mtime: number
  sudo: boolean
}

export interface TermOpenOptions {
  cols: number
  rows: number
  /** shell 就緒後送出的指令 */
  initialCommand?: string
  /** 開 root shell 時自動填入 sudo 密碼 */
  autoSudo?: boolean
}

export type PromptKind = 'sudo' | 'password'

export interface TermExitInfo {
  code?: number | null
  reason: 'exit' | 'disconnected' | 'error'
  message?: string
}

export interface TransferInfo {
  id: string
  connId: string
  direction: 'upload' | 'download'
  label: string
  bytes: number
  total: number
  files: number
  filesDone: number
  status: 'running' | 'done' | 'error' | 'canceled'
  error?: string
}

export type PromptRequest =
  | {
      id: string
      kind: 'hostkey'
      host: string
      port: number
      keyType: string
      fingerprint: string
      status: 'unknown' | 'changed'
      oldFingerprint?: string
      source?: string
    }
  | {
      id: string
      kind: 'secret'
      title: string
      message: string
      allowRemember: boolean
      error?: string
      rememberLabel?: string
    }
  | {
      id: string
      kind: 'kbdint'
      title: string
      instructions: string
      prompts: { prompt: string; echo: boolean }[]
    }
  | {
      id: string
      kind: 'confirm'
      title: string
      message: string
      danger?: boolean
      okLabel?: string
    }

export type HostKeyDecision = 'save' | 'once' | 'reject'
export interface SecretAnswer {
  value: string
  remember: boolean
}

export interface AgentAction {
  label: string
  command: string
  /** 執行前先建立此本機→遠端 localhost 連接埠轉送（如 Codex 1455） */
  forwardPort?: number
  hint?: string
}

export interface AgentDef {
  id: string
  name: string
  command: string
  description?: string
  install?: AgentAction[]
  login?: AgentAction[]
  docsUrl?: string
  builtin?: boolean
  /** 常用額外參數建議 */
  argPresets?: { label: string; args: string }[]
}

export interface RemoteEnvInfo {
  agents: Record<string, string | null>
  tmux: string | null
  node: string | null
  npm: string | null
  git: string | null
  os: string
  shell: string
}

export interface TmuxSession {
  name: string
  windows: number
  attached: boolean
  created: number
}

export interface SudoRunEvent {
  runId: string
  type: 'stdout' | 'stderr' | 'exit' | 'error'
  data?: string
  code?: number | null
}

export interface ExecResult {
  code: number | null
  stdout: string
  stderr: string
}

export interface ActiveForward extends PortForwardSpec {
  connId: string
  status: 'listening' | 'error' | 'stopped'
  error?: string
  connections: number
}

export type AiProvider = 'anthropic' | 'openrouter' | 'openai' | 'remote-cli'
/** 需要 API Key 的服務 */
export type AiKeyProvider = 'anthropic' | 'openrouter' | 'openai'
/** translate／summary：AI 助理；suggest／explain／doc／error：指令助手 */
export type AiTask = 'translate' | 'summary' | 'suggest' | 'explain' | 'doc' | 'error'

export interface AiSettings {
  /** anthropic：Claude API；openrouter：OpenRouter；openai：OpenAI 相容 API（OpenAI、Gemini、Ollama…）；remote-cli：遠端 claude -p */
  provider: AiProvider
  anthropicModel: string
  anthropicBaseUrl: string
  openrouterModel: string
  openrouterBaseUrl: string
  openaiModel: string
  openaiBaseUrl: string
  remoteCommand: string
  /** 新開的 AI 代理分頁預設開啟自動翻譯 */
  autoTranslateDefault: boolean
}

export interface AiKeyStatus {
  anthropic: 'saved' | 'env' | 'none'
  openrouter: 'saved' | 'env' | 'none'
  openai: 'saved' | 'env' | 'none'
  encryptionAvailable: boolean
}

export interface AiModelInfo {
  id: string
  name?: string
  contextLength?: number
  /** 美元／每百萬 tokens */
  promptPrice?: number
  completionPrice?: number
}

/** 測試連線或載入模型時，可暫時覆寫（尚未儲存的）API Key 與 Base URL */
export interface AiProbeOverride {
  apiKey?: string
  baseUrl?: string
}

export interface AiTestResult {
  ok: boolean
  message: string
  models?: AiModelInfo[]
  /** 測試成功且使用了輸入框中的新金鑰時，已自動儲存 */
  savedKey?: boolean
}

export interface AiRunRequest {
  task: AiTask
  text: string
  /** remote-cli 模式要在哪條連線上執行 */
  connId?: string
}

export interface CommandDoc {
  query: string
  source: 'man' | 'help' | 'builtin' | 'pydoc'
  text: string
}

export interface TranscriptMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  ts?: number
}

export interface TranscriptCursor {
  file: string
  offset: number
}

export interface TranscriptRead {
  file: string | null
  messages: TranscriptMessage[]
  cursor: TranscriptCursor | null
  /** true：這次是從新檔案（或檔案尾端）重新讀取，而非接續上次位置 */
  fresh: boolean
}

export interface Settings {
  theme: 'dark' | 'light'
  termFontFamily: string
  termFontSize: number
  termScrollback: number
  termCursorStyle: 'block' | 'bar' | 'underline'
  termCursorBlink: boolean
  copyOnSelect: boolean
  rightClickPaste: boolean
  /** Shift+Enter 送出的序列，方便在 AI 代理中換行 */
  shiftEnter: 'esc-cr' | 'lf' | 'cr'
  editorFontSize: number
  editorWordWrap: boolean
  editorMinimap: boolean
  agentUseTmux: boolean
  sudoAutoFillRoot: boolean
  fallbackEncoding: string
  customAgents: AgentDef[]
  showHiddenFiles: boolean
  ai: AiSettings
}
