import * as fs from 'node:fs'
import * as path from 'node:path'
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import type { AiKeyProvider, AiProbeOverride, AiRunRequest, PortForwardSpec, X11Defaults, X11Settings, ProfileInput, PromptKind, Settings, TermOpenOptions, TranscriptCursor } from '@shared/types'
import type { AiService } from './ai-service'
import { decodeText, encodeText } from './core/encoding'
import { toYtError, YtError } from './core/errors'
import type { Core } from './core/manager'
import type { PromptBroker } from './prompts'
import { readUserSshConfig } from './sshconfig'
import type { Store } from './store'
import { safeLocalName } from './core/transfer'
import { defaultDisplay, findLocalXServer, probeXServer, startLocalXServer, xauthorityPath } from './core/x11'
import { resolveLang, setLang, t as tt } from '@shared/i18n'

type Fn = (...args: never[]) => unknown

/** Electron 45+ 的剪貼簿為非同步 W3C 風格 API */
async function readClipboardImage(): Promise<{ buf: Buffer; ext: string } | null> {
  const items = await clipboard.read()
  for (const it of items) {
    const t = it.types.find((x) => x.startsWith('image/'))
    if (!t) continue
    const blob = (await it.getType(t)) as Blob
    return { buf: Buffer.from(await blob.arrayBuffer()), ext: t.split('/')[1].replace('jpeg', 'jpg') }
  }
  return null
}

/**
 * 只接受主視窗本身（主框架、我們自己的頁面）送來的 IPC。
 * 縱深防禦：即使日後出現可被導向或嵌入的頁面，也無法呼叫主程序的功能。
 */
let trusted: (e: IpcMainEvent | IpcMainInvokeEvent) => boolean = () => false

export function isAppUrl(url: string, devUrl = process.env.ELECTRON_RENDERER_URL): boolean {
  if (devUrl) return url.startsWith(devUrl)
  return /^file:\/\/.+\/renderer\/index\.html(?:[?#].*)?$/.test(url)
}

function onMsg(channel: string, fn: (...args: never[]) => unknown): void {
  ipcMain.on(channel, (e, ...args) => {
    if (trusted(e)) (fn as (...a: unknown[]) => unknown)(...args)
  })
}

function handle(channel: string, fn: Fn): void {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!trusted(e)) throw new Error(tt('[FORBIDDEN] 拒絕來自不受信任頁面的要求'))
    try {
      return await (fn as (...a: unknown[]) => unknown)(...args)
    } catch (e) {
      // 統一轉為 "[CODE] 訊息" 讓介面判斷
      throw new Error(toYtError(e).message)
    }
  })
}

export function registerIpc(deps: {
  core: Core
  store: Store
  prompts: PromptBroker
  getWin: () => BrowserWindow | null
  ai: AiService
}): void {
  const { core, store, prompts, getWin, ai } = deps
  const parent = (): BrowserWindow | undefined => getWin() ?? undefined
  trusted = (e) => {
    const w = getWin()
    if (!w || e.sender !== w.webContents) return false
    const f = e.senderFrame
    return !!f && f === w.webContents.mainFrame && isAppUrl(f.url)
  }
  /** 本機檔案只允許讀寫使用者從對話框選過的路徑（介面無法任意指定本機路徑） */
  const grantedLocal = new Set<string>()
  const grant = (p: string): string => {
    grantedLocal.add(path.resolve(p))
    return p
  }
  const granted = (p: string): string => {
    if (typeof p !== 'string' || !grantedLocal.has(path.resolve(p)))
      throw new YtError('FORBIDDEN', tt('只能讀寫從「開啟／另存新檔」選擇的本機檔案'))
    return p
  }

  // ---------- app ----------
  handle('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    encryptionAvailable: store.encryptionAvailable,
    userData: app.getPath('userData'),
    locale: app.getLocale()
  }))
  handle('app:openExternal', async (url: string) => {
    if (/^https?:\/\//i.test(url)) await shell.openExternal(url)
  })
  handle('app:knownHosts', () => store.listKnownHosts())
  handle('app:toggleDevTools', () => getWin()?.webContents.toggleDevTools())
  handle('app:toggleFullscreen', () => {
    const w = getWin()
    if (w) w.setFullScreen(!w.isFullScreen())
  })
  handle('app:zoom', (delta: number) => {
    const w = getWin()
    if (!w) return
    const z = w.webContents.getZoomLevel()
    w.webContents.setZoomLevel(delta === 0 ? 0 : Math.max(-3, Math.min(4, z + delta)))
  })
  handle('app:removeKnownHost', (id: string) => store.removeKnownHost(id))

  // ---------- profiles ----------
  handle('profiles:list', () => store.listProfiles())
  handle('profiles:save', (p: ProfileInput) => {
    if (!p.host?.trim()) throw new YtError('INVALID', tt('請輸入主機位址'))
    if (!p.username?.trim()) throw new YtError('INVALID', tt('請輸入使用者名稱'))
    return store.upsertProfile(p)
  })
  handle('profiles:remove', (id: string) => store.deleteProfile(id))
  handle('profiles:pickKeyFile', async () => {
    const r = await dialog.showOpenDialog(parent()!, {
      title: tt('選擇私鑰檔'),
      defaultPath: path.join(app.getPath('home'), '.ssh'),
      properties: ['openFile', 'showHiddenFiles']
    })
    return r.canceled ? null : r.filePaths[0]
  })
  handle('profiles:importSshConfig', () => {
    const hosts = readUserSshConfig()
    let added = 0
    let skipped = 0
    const ids = new Map<string, string>()
    for (const h of hosts) {
      const exist = store.findByName(h.alias)
      if (exist) {
        ids.set(h.alias, exist.id)
        skipped++
        continue
      }
      const p = store.upsertProfile({
        name: h.alias,
        host: h.hostName,
        port: h.port ?? 22,
        username: h.user ?? process.env.USER ?? process.env.USERNAME ?? 'root',
        auth: h.identityFile ? 'key' : 'auto',
        keyPath: h.identityFile,
        x11: h.forwardX11 || undefined,
        group: '~/.ssh/config'
      })
      ids.set(h.alias, p.id)
      added++
    }
    for (const h of hosts) {
      if (!h.proxyJump) continue
      const id = ids.get(h.alias)
      const jid = ids.get(h.proxyJump)
      const p = id && store.listProfiles().find((x) => x.id === id)
      if (p && jid && !p.jumpProfileId) store.upsertProfile({ ...p, jumpProfileId: jid })
    }
    return { added, skipped }
  })

  // ---------- settings ----------
  handle('settings:get', () => store.settings)
  handle('settings:set', (partial: Partial<Settings>) => {
    const s = store.setSettings(partial)
    // 主程序的訊息（錯誤、對話框、macOS 選單）也跟著換語言
    if ('lang' in partial) setLang(resolveLang(s.lang, [app.getLocale()]))
    return s
  })

  // ---------- connections ----------
  handle('conn:open', (profileId: string, connId: string) => core.openConnection(profileId, connId))
  handle('conn:close', (connId: string) => core.closeConnection(connId))
  handle('conn:list', () => core.listConnections())

  // ---------- terminals ----------
  handle('term:open', (connId: string, termId: string, opts: TermOpenOptions) => core.openTerminal(connId, termId, opts))
  handle('term:close', (termId: string) => core.termClose(termId))
  handle('term:fill', (termId: string, kind: PromptKind) => core.termFill(termId, kind))
  onMsg('term:write', (termId: string, data: string) => core.termWrite(termId, data))
  onMsg('term:resize', (termId: string, cols: number, rows: number) => core.termResize(termId, cols, rows))
  onMsg('term:ack', (termId: string, bytes: number) => core.termAck(termId, bytes))

  // ---------- files ----------
  handle('fs:list', (c: string, d: string, sudo?: boolean) => core.listDir(c, d, sudo))
  handle('fs:read', (c: string, p: string, o?: { sudo?: boolean; force?: boolean }) => core.readFile(c, p, o))
  handle('fs:write', (c: string, p: string, content: string, enc: string, sudo?: boolean) =>
    core.writeFile(c, p, content, enc, sudo)
  )
  handle('fs:stat', (c: string, p: string) => core.stat(c, p))
  handle('fs:realpath', (c: string, p: string) => core.realpath(c, p))
  handle('fs:mkdir', (c: string, p: string, sudo?: boolean) => core.mkdir(c, p, sudo))
  handle('fs:createFile', (c: string, p: string, sudo?: boolean) => core.createFile(c, p, sudo))
  handle('fs:rename', (c: string, a: string, b: string, sudo?: boolean) => core.rename(c, a, b, sudo))
  handle('fs:remove', (c: string, paths: string[], sudo?: boolean) => core.remove(c, paths, sudo))
  handle('fs:chmod', (c: string, p: string, mode: number, o: { sudo?: boolean; recursive?: boolean }) =>
    core.chmod(c, p, mode, o)
  )
  handle('fs:chown', (c: string, p: string, owner: string, rec?: boolean) => core.chown(c, p, owner, rec))

  // ---------- transfers ----------
  handle('transfer:upload', (c: string, locals: string[], dir: string, sudo?: boolean) => core.upload(c, locals, dir, sudo))
  handle('transfer:pickAndUpload', async (c: string, dir: string, kind: 'files' | 'folder', sudo?: boolean) => {
    const r = await dialog.showOpenDialog(parent()!, {
      title: kind === 'folder' ? tt('選擇要上傳的資料夾') : tt('選擇要上傳的檔案'),
      properties: kind === 'folder' ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections']
    })
    if (r.canceled || !r.filePaths.length) return null
    return core.upload(c, r.filePaths, dir, sudo)
  })
  handle('transfer:download', async (c: string, remotePaths: string[], sudo?: boolean) => {
    const r = await dialog.showOpenDialog(parent()!, {
      title: tt('選擇下載位置'),
      defaultPath: app.getPath('downloads'),
      properties: ['openDirectory', 'createDirectory']
    })
    if (r.canceled || !r.filePaths.length) return null
    const info = await core.download(c, remotePaths, r.filePaths[0], sudo)
    if (info.status === 'done' && remotePaths.length === 1)
      shell.showItemInFolder(path.join(r.filePaths[0], safeLocalName(path.posix.basename(remotePaths[0]))))
    return info
  })
  handle('transfer:cancel', (id: string) => core.transfers.cancel(id))

  // ---------- sudo / exec ----------
  handle('sudo:status', (c: string) => core.sudoStatus(c))
  handle('sudo:setPassword', (c: string, pw: string | null) => core.setSudoPassword(c, pw))
  handle('sudo:run', (c: string, runId: string, cmd: string) => core.sudoRun(c, runId, cmd))
  handle('sudo:cancel', (runId: string) => core.sudoCancel(runId))
  handle('exec:run', (c: string, cmd: string, t?: number) => core.exec(c, cmd, t))

  // ---------- agents ----------
  handle('agents:detect', (c: string, agents: { id: string; command: string }[]) => core.detectEnv(c, agents))
  handle('agents:tmuxList', (c: string) => core.tmuxList(c))
  handle('agents:tmuxKill', (c: string, name: string) => core.tmuxKill(c, name))
  handle('agents:pasteClipboardImage', async (c: string) => {
    const img = await readClipboardImage()
    if (!img) return null
    return core.uploadPaste(c, img.buf, img.ext)
  })
  handle('agents:uploadImage', (c: string, data: Uint8Array, ext: string) => {
    if (data.byteLength > 30 * 1024 * 1024) throw new YtError('TOO_LARGE', tt('圖片太大'))
    return core.uploadPaste(c, Buffer.from(data), ext)
  })

  // ---------- AI 翻譯與摘要 ----------
  handle('ai:keyStatus', () => ai.keyStatus())
  handle('ai:setKey', (provider: AiKeyProvider, key: string | null) => ai.setKey(provider, key))
  handle('ai:listModels', (provider: AiKeyProvider, o?: AiProbeOverride) => ai.listModels(provider, o))
  handle('ai:testConnection', (provider: AiKeyProvider, o?: AiProbeOverride) => ai.testConnection(provider, o))
  handle('ai:run', (reqId: string, req: AiRunRequest) => ai.run(reqId, req))
  handle('ai:cancel', (reqId: string) => ai.cancel(reqId))
  handle(
    'ai:transcript',
    (c: string, q: { agentId: string; cwd?: string; tmuxSession?: string; cursor?: TranscriptCursor | null }) =>
      core.readTranscript(c, q)
  )
  handle('cmd:help', (c: string, q: string, lang: 'linux' | 'python') => core.commandHelp(c, q, lang))
  handle('cmd:context', (c: string) => core.commandContext(c))
  handle('ai:tmuxCapture', (c: string, session: string, lines?: number) => core.tmuxCapture(c, session, lines))

  // ---------- forwards ----------
  handle('fwd:list', () => core.listForwards())
  handle('fwd:add', (c: string, spec: PortForwardSpec) => core.addForward(c, spec))
  handle('fwd:remove', (c: string, id: string) => core.removeForward(c, id))

  // ---------- X11 ----------
  handle('x11:defaults', (): X11Defaults => ({
    platform: process.platform,
    display: defaultDisplay(),
    xauthority: xauthorityPath(),
    server: findLocalXServer()?.name ?? null
  }))
  handle('x11:probe', (cfg?: Partial<X11Settings>) => probeXServer({ ...store.settings.x11, ...(cfg ?? {}) }))
  handle('x11:start', async (cfg?: Partial<X11Settings>) => {
    const c = { ...store.settings.x11, ...(cfg ?? {}) }
    const r = await startLocalXServer(c)
    const probe = await probeXServer(c)
    return { started: r.started, probe }
  })
  handle('x11:apps', () => core.listX11Apps())
  handle('x11:launch', (c: string, id: string, cmd: string) => core.launchX11App(c, id, cmd))
  handle('x11:stop', (id: string) => core.stopX11App(id))
  handle('x11:dismiss', (id: string) => core.dismissX11App(id))
  handle('x11:diagnose', (c: string) => core.diagnoseX11(c))
  handle('x11:setEnabled', (c: string, on: boolean) => core.setX11Enabled(c, on))

  // ---------- local files（本機編輯器） ----------
  const readLocal = async (p: string) => {
    const buf = await fs.promises.readFile(p)
    if (buf.length > 20 * 1024 * 1024) throw new YtError('TOO_LARGE', tt('檔案太大'))
    try {
      const { text, encoding } = decodeText(buf, store.settings.fallbackEncoding)
      const st = await fs.promises.stat(p)
      return { content: text, encoding, size: buf.length, mtime: st.mtimeMs, sudo: false }
    } catch (e) {
      if ((e as { code?: string }).code === 'BINARY') throw new YtError('BINARY', tt('這看起來是二進位檔，無法以文字編輯器開啟'))
      throw e
    }
  }
  handle('local:open', async () => {
    const r = await dialog.showOpenDialog(parent()!, { title: tt('開啟本機檔案'), properties: ['openFile'] })
    if (r.canceled || !r.filePaths.length) return null
    return { path: grant(r.filePaths[0]), result: await readLocal(r.filePaths[0]) }
  })
  handle('local:read', (p: string) => readLocal(granted(p)))
  handle('local:write', (p: string, content: string, enc: string) => fs.promises.writeFile(granted(p), encodeText(content, enc)))
  handle('local:saveAs', async (name: string, content: string, enc: string) => {
    const r = await dialog.showSaveDialog(parent()!, { title: tt('另存新檔'), defaultPath: path.join(app.getPath('documents'), name) })
    if (r.canceled || !r.filePath) return null
    await fs.promises.writeFile(r.filePath, encodeText(content, enc))
    return grant(r.filePath)
  })

  // ---------- clipboard ----------
  handle('clipboard:readText', () => clipboard.readText())
  handle('clipboard:writeText', (t: string) => clipboard.writeText(t))
  handle('clipboard:hasImage', async () => !!(await readClipboardImage()))

  // ---------- prompts ----------
  onMsg('prompt:respond', (id: string, value: unknown) => prompts.respond(id, value))
}
