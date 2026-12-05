import type { CmdLang } from './cmd'
import type {
  TermNotice,
  X11App,
  X11Check,
  X11Defaults,
  X11Probe,
  X11Settings,
  AiKeyProvider,
  AiModelInfo,
  AiProbeOverride,
  AiTestResult,
  ActiveForward,
  CommandDoc,
  AiKeyStatus,
  AiRunRequest,
  TranscriptCursor,
  TranscriptRead,
  ConnInfo,
  FileEntry,
  FileReadResult,
  PortForwardSpec,
  Profile,
  ProfileInput,
  PromptKind,
  PromptRequest,
  RemoteEnvInfo,
  Settings,
  SudoRunEvent,
  TermExitInfo,
  TermOpenOptions,
  TmuxSession,
  TransferInfo
} from './types'

type Unsub = () => void

/** preload 透過 contextBridge 暴露給介面的 API（window.api） */
export interface YtApi {
  platform: string
  app: {
    info(): Promise<{ version: string; platform: string; encryptionAvailable: boolean; userData: string; locale: string }>
    openExternal(url: string): Promise<void>
    knownHosts(): Promise<{ id: string; keyType: string; fingerprint: string; addedAt: number }[]>
    removeKnownHost(id: string): Promise<void>
    toggleDevTools(): Promise<void>
    toggleFullscreen(): Promise<void>
    zoom(delta: number): Promise<void>
    setDirtyCount(n: number): void
  }
  profiles: {
    list(): Promise<Profile[]>
    save(p: ProfileInput): Promise<Profile>
    remove(id: string): Promise<void>
    importSshConfig(): Promise<{ added: number; skipped: number }>
    pickKeyFile(): Promise<string | null>
  }
  settings: {
    get(): Promise<Settings>
    set(partial: Partial<Settings>): Promise<Settings>
  }
  conn: {
    open(profileId: string, connId: string): Promise<ConnInfo>
    close(connId: string): Promise<void>
    list(): Promise<ConnInfo[]>
    onStatus(cb: (info: ConnInfo) => void): Unsub
  }
  term: {
    open(connId: string, termId: string, opts: TermOpenOptions): Promise<void>
    write(termId: string, data: string): void
    resize(termId: string, cols: number, rows: number): void
    ack(termId: string, bytes: number): void
    close(termId: string): Promise<void>
    fill(termId: string, kind: PromptKind): Promise<boolean>
    onData(cb: (termId: string, data: Uint8Array) => void): Unsub
    onExit(cb: (termId: string, info: TermExitInfo) => void): Unsub
    onPrompt(cb: (termId: string, kind: PromptKind | null) => void): Unsub
    onNotice(cb: (termId: string, kind: TermNotice) => void): Unsub
  }
  fs: {
    list(connId: string, dir: string, sudo?: boolean): Promise<FileEntry[]>
    read(connId: string, p: string, opts?: { sudo?: boolean; force?: boolean }): Promise<FileReadResult>
    write(connId: string, p: string, content: string, encoding: string, sudo?: boolean): Promise<{ mtime: number; size: number }>
    stat(connId: string, p: string): Promise<FileEntry>
    realpath(connId: string, p: string): Promise<string>
    mkdir(connId: string, p: string, sudo?: boolean): Promise<void>
    createFile(connId: string, p: string, sudo?: boolean): Promise<void>
    rename(connId: string, from: string, to: string, sudo?: boolean): Promise<void>
    remove(connId: string, paths: string[], sudo?: boolean): Promise<void>
    chmod(connId: string, p: string, mode: number, opts: { sudo?: boolean; recursive?: boolean }): Promise<void>
    chown(connId: string, p: string, owner: string, recursive?: boolean): Promise<void>
  }
  transfer: {
    /** 上傳拖放進來的檔案；只接受 File 物件，介面無法任意指定本機路徑 */
    uploadFiles(connId: string, files: File[], remoteDir: string, sudo?: boolean): Promise<TransferInfo | null>
    pickAndUpload(connId: string, remoteDir: string, kind: 'files' | 'folder', sudo?: boolean): Promise<TransferInfo | null>
    download(connId: string, remotePaths: string[], sudo?: boolean): Promise<TransferInfo | null>
    cancel(id: string): Promise<void>
    onProgress(cb: (t: TransferInfo) => void): Unsub
  }
  sudo: {
    status(connId: string): Promise<{ available: boolean; passwordless: boolean }>
    setPassword(connId: string, pw: string | null): Promise<void>
    run(connId: string, runId: string, command: string): Promise<number | null>
    cancel(runId: string): Promise<void>
    onRun(cb: (ev: SudoRunEvent) => void): Unsub
  }
  exec(connId: string, command: string, timeoutMs?: number): Promise<{ code: number | null; stdout: string; stderr: string }>
  agents: {
    detect(connId: string, agents: { id: string; command: string }[]): Promise<RemoteEnvInfo>
    tmuxList(connId: string): Promise<TmuxSession[]>
    tmuxKill(connId: string, name: string): Promise<void>
    /** 把剪貼簿圖片上傳到遠端，回傳遠端路徑；剪貼簿沒有圖片時回傳 null */
    pasteClipboardImage(connId: string): Promise<string | null>
    uploadImage(connId: string, data: Uint8Array, ext: string): Promise<string>
  }
  ai: {
    keyStatus(): Promise<AiKeyStatus>
    setKey(provider: AiKeyProvider, key: string | null): Promise<AiKeyStatus>
    /** 載入可用模型；override 可帶入尚未儲存的金鑰或網址 */
    listModels(provider: AiKeyProvider, override?: AiProbeOverride): Promise<AiModelInfo[]>
    /** 測試金鑰與連線（不呼叫模型、不產生費用），失敗時 ok=false 並附原因 */
    testConnection(provider: AiKeyProvider, override?: AiProbeOverride): Promise<AiTestResult>
    /** 執行翻譯或摘要；串流片段透過 onDelta 送達，完成後回傳全文 */
    run(reqId: string, req: AiRunRequest): Promise<string>
    cancel(reqId: string): Promise<void>
    onDelta(cb: (reqId: string, text: string) => void): Unsub
    transcript(
      connId: string,
      q: { agentId: string; cwd?: string; tmuxSession?: string; cursor?: TranscriptCursor | null }
    ): Promise<TranscriptRead & { cwd: string }>
    tmuxCapture(connId: string, session: string, lines?: number): Promise<string>
  }
  cmd: {
    /** 在遠端查詢 man／--help／pydoc 說明文件 */
    help(connId: string, query: string, lang: CmdLang): Promise<CommandDoc>
    /** 遠端環境摘要（作業系統、Python、可用工具），供 AI 建議指令時參考 */
    context(connId: string): Promise<string>
  }
  x11: {
    /** 本機預設值（作業系統、預設顯示、Xauthority 路徑、可自動啟動的 X 伺服器） */
    defaults(): Promise<X11Defaults>
    /** 測試本機 X 伺服器；可帶入尚未儲存的設定 */
    probe(cfg?: Partial<X11Settings>): Promise<X11Probe>
    /** 啟動本機 X 伺服器（VcXsrv／Xming／XQuartz） */
    start(cfg?: Partial<X11Settings>): Promise<{ started: string | null; probe: X11Probe }>
    apps(): Promise<X11App[]>
    launch(connId: string, appId: string, command: string): Promise<X11App>
    stop(appId: string): Promise<void>
    dismiss(appId: string): Promise<void>
    diagnose(connId: string): Promise<X11Check[]>
    /** 目前連線之後開啟的終端機是否要求 X11 轉送 */
    setEnabled(connId: string, on: boolean): Promise<void>
    onApps(cb: (list: X11App[]) => void): Unsub
  }
  fwd: {
    list(): Promise<ActiveForward[]>
    add(connId: string, spec: PortForwardSpec): Promise<void>
    remove(connId: string, id: string): Promise<void>
    onChange(cb: (list: ActiveForward[]) => void): Unsub
  }
  local: {
    open(): Promise<{ path: string; result: FileReadResult } | null>
    read(p: string): Promise<FileReadResult>
    write(p: string, content: string, encoding: string): Promise<void>
    saveAs(defaultName: string, content: string, encoding: string): Promise<string | null>
  }
  clipboard: {
    readText(): Promise<string>
    writeText(t: string): Promise<void>
    hasImage(): Promise<boolean>
  }
  prompts: {
    onRequest(cb: (req: PromptRequest) => void): Unsub
    respond(id: string, value: unknown): void
  }
}
