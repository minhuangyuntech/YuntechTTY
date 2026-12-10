import type { LangSetting } from './i18n'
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
  /** X11 轉送：終端機中執行的圖形程式顯示在本機 */
  x11?: boolean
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
  x11?: boolean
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
  x11?: X11ConnStatus
}

/** 連線的 X11 轉送狀態 */
export interface X11ConnStatus {
  /** 連線設定是否為終端機開啟 X11 轉送 */
  enabled: boolean
  /** 本機 X 顯示 */
  display: string
  /** 目前開著的 X 連線數 */
  active: number
  total: number
  rejected: number
  /** 伺服器拒絕 X11 轉送（X11Forwarding no 或沒有 xauth） */
  refused: boolean
  lastError?: string
}

export interface X11Settings {
  /** 本機 X 顯示；空白＝自動（Windows：localhost:0.0；其他：$DISPLAY） */
  display: string
  /** Xauthority 檔案；空白＝$XAUTHORITY 或 ~/.Xauthority */
  xauthority: string
  /** 需要時自動啟動本機 X 伺服器（VcXsrv、Xming、XQuartz） */
  autoStart: boolean
}

export interface X11Probe {
  ok: boolean
  display: string
  target: string
  message: string
  vendor?: string
  width?: number
  height?: number
  usedCookie: boolean
}

export interface X11Defaults {
  platform: string
  display: string
  xauthority: string
  /** 可自動啟動的本機 X 伺服器名稱 */
  server: string | null
}

/** 從「工具 → X11」啟動的遠端圖形程式 */
export interface X11App {
  id: string
  connId: string
  command: string
  status: 'starting' | 'running' | 'exited' | 'error'
  pid?: number
  code?: number | null
  signal?: string
  /** 最近的輸出（stdout＋stderr） */
  output: string
  startedAt: number
  endedAt?: number
}

export interface X11Check {
  /** null＝略過 */
  ok: boolean | null
  label: string
  detail: string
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
/** 終端機中偵測到圖形程式無法開啟畫面：x11-off＝分頁開啟時沒有 X11；x11-fail＝有 X11 但仍失敗 */
export type TermNotice = 'x11-off' | 'x11-fail'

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
/** ask：針對工作階段紀錄追問（內容含紀錄、摘要、先前的問答與問題） */
export type AiTask = 'translate' | 'summary' | 'ask' | 'suggest' | 'explain' | 'doc' | 'error'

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
  /** 送出前遮蔽密碼、API Key、私鑰等敏感資訊 */
  redactSecrets: boolean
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
  /** 介面語言；auto 依作業系統語言 */
  lang: LangSetting
  theme: 'dark' | 'light'
  /** 左側面板（連線、檔案、AI 代理、工具、指令助手）的文字大小，px；13 為原始大小 */
  sideFontSize: number
  /** 終端機右側 AI 助理的文字大小，px；13 為原始大小 */
  aiFontSize: number
  termFontFamily: string
  termFontSize: number
  termScrollback: number
  termCursorStyle: 'block' | 'bar' | 'underline'
  termCursorBlink: boolean
  copyOnSelect: boolean
  /** 允許遠端程式以 OSC 52 寫入本機剪貼簿（tmux 滑鼠模式拖曳選取就是用它複製） */
  osc52Clipboard: boolean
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
  x11: X11Settings
}
