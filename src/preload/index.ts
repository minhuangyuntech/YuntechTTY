import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { YtApi } from '../shared/api'

const inv = (ch: string, ...args: unknown[]): Promise<never> => ipcRenderer.invoke(ch, ...args) as Promise<never>

function on<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const listener = (_e: Electron.IpcRendererEvent, ...args: unknown[]): void => cb(...(args as A))
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: YtApi = {
  platform: process.platform,
  app: {
    info: () => inv('app:info'),
    openExternal: (url) => inv('app:openExternal', url),
    knownHosts: () => inv('app:knownHosts'),
    removeKnownHost: (id) => inv('app:removeKnownHost', id),
    toggleDevTools: () => inv('app:toggleDevTools'),
    toggleFullscreen: () => inv('app:toggleFullscreen'),
    zoom: (d) => inv('app:zoom', d),
    setDirtyCount: (n) => ipcRenderer.send('app:dirty', n)
  },
  profiles: {
    list: () => inv('profiles:list'),
    save: (p) => inv('profiles:save', p),
    remove: (id) => inv('profiles:remove', id),
    importSshConfig: () => inv('profiles:importSshConfig'),
    pickKeyFile: () => inv('profiles:pickKeyFile')
  },
  settings: {
    get: () => inv('settings:get'),
    set: (p) => inv('settings:set', p)
  },
  conn: {
    open: (profileId, connId) => inv('conn:open', profileId, connId),
    close: (connId) => inv('conn:close', connId),
    list: () => inv('conn:list'),
    onStatus: (cb) => on('conn:status', cb)
  },
  term: {
    open: (c, t, o) => inv('term:open', c, t, o),
    write: (t, d) => ipcRenderer.send('term:write', t, d),
    resize: (t, c, r) => ipcRenderer.send('term:resize', t, c, r),
    ack: (t, n) => ipcRenderer.send('term:ack', t, n),
    close: (t) => inv('term:close', t),
    fill: (t, k) => inv('term:fill', t, k),
    onData: (cb) => on('term:data', cb),
    onExit: (cb) => on('term:exit', cb),
    onPrompt: (cb) => on('term:prompt', cb),
    onNotice: (cb) => on('term:notice', cb)
  },
  fs: {
    list: (c, d, s) => inv('fs:list', c, d, s),
    read: (c, p, o) => inv('fs:read', c, p, o),
    write: (c, p, content, e, s) => inv('fs:write', c, p, content, e, s),
    stat: (c, p) => inv('fs:stat', c, p),
    realpath: (c, p) => inv('fs:realpath', c, p),
    mkdir: (c, p, s) => inv('fs:mkdir', c, p, s),
    createFile: (c, p, s) => inv('fs:createFile', c, p, s),
    rename: (c, a, b, s) => inv('fs:rename', c, a, b, s),
    remove: (c, ps, s) => inv('fs:remove', c, ps, s),
    chmod: (c, p, m, o) => inv('fs:chmod', c, p, m, o),
    chown: (c, p, o, r) => inv('fs:chown', c, p, o, r)
  },
  transfer: {
    // 只接受使用者拖放的檔案（File 物件），介面無法任意指定本機路徑
    uploadFiles: (c, files, d, s) => {
      const paths = files
        .map((f) => {
          try {
            return webUtils.getPathForFile(f)
          } catch {
            return ''
          }
        })
        .filter(Boolean)
      return paths.length ? inv('transfer:upload', c, paths, d, s) : Promise.resolve(null)
    },
    pickAndUpload: (c, d, k, s) => inv('transfer:pickAndUpload', c, d, k, s),
    download: (c, ps, s) => inv('transfer:download', c, ps, s),
    cancel: (id) => inv('transfer:cancel', id),
    onProgress: (cb) => on('transfer', cb),
  },
  sudo: {
    status: (c) => inv('sudo:status', c),
    setPassword: (c, pw) => inv('sudo:setPassword', c, pw),
    run: (c, id, cmd) => inv('sudo:run', c, id, cmd),
    cancel: (id) => inv('sudo:cancel', id),
    onRun: (cb) => on('sudo:run', cb)
  },
  exec: (c, cmd, t) => inv('exec:run', c, cmd, t),
  agents: {
    detect: (c, a) => inv('agents:detect', c, a),
    tmuxList: (c) => inv('agents:tmuxList', c),
    tmuxKill: (c, n) => inv('agents:tmuxKill', c, n),
    pasteClipboardImage: (c) => inv('agents:pasteClipboardImage', c),
    uploadImage: (c, d, e) => inv('agents:uploadImage', c, d, e)
  },
  ai: {
    keyStatus: () => inv('ai:keyStatus'),
    setKey: (p, k) => inv('ai:setKey', p, k),
    listModels: (p, o) => inv('ai:listModels', p, o),
    testConnection: (p, o) => inv('ai:testConnection', p, o),
    run: (id, req) => inv('ai:run', id, req),
    cancel: (id) => inv('ai:cancel', id),
    onDelta: (cb) => on('ai:delta', cb),
    transcript: (c, q) => inv('ai:transcript', c, q),
    tmuxCapture: (c, s, n) => inv('ai:tmuxCapture', c, s, n)
  },
  cmd: {
    help: (c, q, l) => inv('cmd:help', c, q, l),
    context: (c) => inv('cmd:context', c)
  },
  fwd: {
    list: () => inv('fwd:list'),
    add: (c, s) => inv('fwd:add', c, s),
    remove: (c, id) => inv('fwd:remove', c, id),
    onChange: (cb) => on('fwd:list', cb)
  },
  x11: {
    defaults: () => inv('x11:defaults'),
    probe: (cfg) => inv('x11:probe', cfg),
    start: (cfg) => inv('x11:start', cfg),
    apps: () => inv('x11:apps'),
    launch: (c, id, cmd) => inv('x11:launch', c, id, cmd),
    stop: (id) => inv('x11:stop', id),
    dismiss: (id) => inv('x11:dismiss', id),
    diagnose: (c) => inv('x11:diagnose', c),
    setEnabled: (c, on) => inv('x11:setEnabled', c, on),
    onApps: (cb) => on('x11:apps', cb)
  },
  local: {
    open: () => inv('local:open'),
    read: (p) => inv('local:read', p),
    write: (p, c, e) => inv('local:write', p, c, e),
    saveAs: (n, c, e) => inv('local:saveAs', n, c, e)
  },
  clipboard: {
    readText: () => inv('clipboard:readText'),
    writeText: (t) => inv('clipboard:writeText', t),
    hasImage: () => inv('clipboard:hasImage')
  },
  prompts: {
    onRequest: (cb) => on('prompt:request', cb),
    respond: (id, v) => ipcRenderer.send('prompt:respond', id, v)
  }
}

contextBridge.exposeInMainWorld('api', api)

// 選單事件
contextBridge.exposeInMainWorld('ytMenu', {
  on: (cb: (action: string) => void) => on('menu', cb)
})
