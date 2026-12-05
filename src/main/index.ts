import * as path from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell, type MenuItemConstructorOptions } from 'electron'
import { AiService } from './ai-service'
import { Core } from './core/manager'
import { registerIpc } from './ipc'
import { PromptBroker } from './prompts'
import { readOpenSshKnownHosts } from './sshconfig'
import { Store } from './store'
import { onLangChange, resolveLang, setLang, t as tt } from '@shared/i18n'

// 測試或攜帶版可用 YT_USER_DATA 指定資料夾
if (process.env.YT_USER_DATA) app.setPath('userData', process.env.YT_USER_DATA)

let win: BrowserWindow | null = null
let dirtyCount = 0

// 縱深防禦：任何 webContents 都不能嵌入 <webview>、開新視窗或導向外部網址
app.on('web-contents-created', (_e, wc) => {
  wc.on('will-attach-webview', (ev) => ev.preventDefault())
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
})

/** 介面只需要剪貼簿；相機、麥克風、定位、通知等權限一律拒絕（Electron 預設會全部允許） */
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'clipboard-read'])
ipcMain.on('app:dirty', (_e, n: number) => (dirtyCount = Number(n) || 0))
const getWin = (): BrowserWindow | null => (win && !win.isDestroyed() ? win : null)
const send = (channel: string, ...args: unknown[]): void => {
  const w = getWin()
  if (w) w.webContents.send(channel, ...args)
}

/**
 * macOS 需要原生選單才能讓 Cmd+C/V/Q 正常運作；Windows/Linux 則不設選單，
 * 避免選單快速鍵（Ctrl+C、Ctrl+R、Alt…）攔截終端機按鍵，改由介面自行處理快捷鍵。
 */
function buildMenu(): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null)
    return
  }
  const template: MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    {
      label: tt('檔案'),
      submenu: [
        { label: tt('新增連線…'), accelerator: 'Cmd+Shift+N', click: () => send('menu', 'new-profile') },
        { label: tt('開啟本機檔案…'), accelerator: 'Cmd+Shift+O', click: () => send('menu', 'open-local') },
        { type: 'separator' },
        { label: tt('設定…'), accelerator: 'Cmd+,', click: () => send('menu', 'settings') },
        { type: 'separator' },
        { role: 'close', label: tt('關閉視窗') }
      ]
    },
    {
      label: tt('編輯'),
      submenu: [
        { role: 'undo', label: tt('復原') },
        { role: 'redo', label: tt('重做') },
        { type: 'separator' },
        { role: 'cut', label: tt('剪下') },
        { role: 'copy', label: tt('複製') },
        { role: 'paste', label: tt('貼上') },
        { role: 'selectAll', label: tt('全選') }
      ]
    },
    {
      label: tt('檢視'),
      submenu: [
        { label: tt('指令助手'), accelerator: 'Cmd+5', click: () => send('menu', 'panel:commands') },
        { type: 'separator' },
        { role: 'resetZoom', label: tt('介面縮放還原') },
        { role: 'zoomIn', label: tt('放大介面') },
        { role: 'zoomOut', label: tt('縮小介面') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: tt('全螢幕') },
        { role: 'toggleDevTools', label: tt('開發人員工具') }
      ]
    },
    { role: 'windowMenu', label: tt('視窗') }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function createWindow(core: Core, prompts: PromptBroker): void {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: 'YuntechTTY',
    backgroundColor: '#16181d',
    icon: path.join(__dirname, '../../resources/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  })
  win.once('ready-to-show', () => win?.show())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    const dev = process.env.ELECTRON_RENDERER_URL
    if (!(dev && url.startsWith(dev))) e.preventDefault()
  })
  // 重新載入時取消掛著的對話框
  win.webContents.on('did-start-loading', () => prompts.cancelAll())
  win.on('close', (e) => {
    const active = core.listConnections().filter((c) => c.status === 'connected').length
    if ((active > 0 || dirtyCount > 0) && !process.env.YT_NO_CONFIRM_QUIT) {
      const parts: string[] = []
      if (dirtyCount > 0) parts.push(tt('{dirtyCount} 個檔案尚未儲存', { dirtyCount }))
      if (active > 0) parts.push(tt('仍有 {active} 條 SSH 連線', { active }))
      const r = dialog.showMessageBoxSync(win!, {
        type: dirtyCount > 0 ? 'warning' : 'question',
        buttons: [tt('結束'), tt('取消')],
        defaultId: 1,
        cancelId: 1,
        title: 'YuntechTTY',
        message: tt('{parts}，確定要結束嗎？', { parts: parts.join(tt('，')) }),
        detail: tt('在 tmux 中執行的 AI 代理會繼續在遠端執行，下次可重新接回。')
      })
      if (r !== 0) e.preventDefault()
    }
  })
  win.on('closed', () => {
    win = null
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'))
}

if (!app.requestSingleInstanceLock() && !process.env.YT_ALLOW_MULTI) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })

  app.whenReady().then(() => {
    app.setAppUserModelId('tw.edu.yuntech.yuntechtty')
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(ALLOWED_PERMISSIONS.has(permission)))
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission))
    const store = new Store(app.getPath('userData'))
    // 介面語言：設定為「跟隨系統」時依作業系統語言
    setLang(resolveLang(store.settings.lang, [app.getLocale()]))
    onLangChange(() => buildMenu())
    const prompts = new PromptBroker(getWin)
    const core = new Core(
      {
        connStatus: (info) => send('conn:status', info),
        termData: (id, data) => send('term:data', id, data),
        termExit: (id, info) => send('term:exit', id, info),
        termPrompt: (id, kind) => send('term:prompt', id, kind),
        termNotice: (id, kind) => send('term:notice', id, kind),
        transfer: (t) => send('transfer', t),
        forwards: (list) => send('fwd:list', list),
        sudoRun: (ev) => send('sudo:run', ev),
        x11Apps: (list) => send('x11:apps', list)
      },
      {
        ui: prompts,
        knownHosts: store,
        profiles: {
          resolve: (id) => store.resolve(id),
          remember: (id, kind, value) => store.remember(id, kind, value),
          touch: (id) => store.touch(id)
        },
        readOpenSshKnownHosts,
        fallbackEncoding: () => store.settings.fallbackEncoding,
        x11Config: () => store.settings.x11
      }
    )
    registerIpc({ core, store, prompts, getWin, ai: new AiService(store, core, send) })
    buildMenu()
    createWindow(core, prompts)
    app.on('before-quit', () => core.closeAll())
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow(core, prompts)
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
