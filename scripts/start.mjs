// 啟動 YuntechTTY：必要時安裝相依套件、重新建置，再以背景方式開啟程式。
//   node scripts/start.mjs            一般啟動
//   node scripts/start.mjs --rebuild  強制重新建置
//   node scripts/start.mjs --dev      開發模式（熱重載，視窗關閉前主控台會保留）
import { spawn, spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
process.chdir(root)
const args = process.argv.slice(2)
const isWin = process.platform === 'win32'
const npm = isWin ? 'npm.cmd' : 'npm'
const log = (m) => console.log(`[YuntechTTY] ${m}`)

/** 執行 npm（Windows 的 npm.cmd 必須透過 shell 執行） */
function runNpm(npmArgs) {
  const r = spawnSync(npm, npmArgs, { stdio: 'inherit', shell: isWin })
  if (r.status !== 0) {
    log(`執行失敗：npm ${npmArgs.join(' ')}`)
    process.exit(r.status ?? 1)
  }
}

/** 執行 Node 腳本：不透過 shell，路徑含空白（C:\\Program Files\\…）也不會被切斷 */
function runNode(nodeArgs) {
  const r = spawnSync(process.execPath, nodeArgs, { stdio: 'inherit', shell: false })
  if (r.status !== 0) {
    log(`執行失敗：node ${nodeArgs.join(' ')}`)
    process.exit(r.status ?? 1)
  }
}

// Electron 45 與 @electron/get 需要 Node.js 22.12 以上（可直接 require ES 模組的版本）
const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 12)) {
  log(`目前的 Node.js 是 ${process.version}，YuntechTTY 需要 22.12 以上。`)
  log('請到 https://nodejs.org/ 下載並安裝 LTS 版本，或在 PowerShell 執行：winget install OpenJS.NodeJS.LTS')
  log('安裝後請關閉並重新開啟終端機視窗，確認 node --version 已更新，再執行一次 start.bat。')
  process.exit(1)
}

// 1. 相依套件：第一次執行，或 package-lock.json 比上次安裝新（git pull 帶來的套件更新、安全修補）時安裝
//    --no-save：照 package-lock.json 安裝，但不改寫它。不同版本的 npm 會改寫 lockfile 的細節，
//    留下「本機修改」，之後 git pull 就會失敗（Your local changes … would be overwritten）。
const INSTALL = ['install', '--no-save', '--no-audit', '--no-fund']
const lockFile = path.join(root, 'package-lock.json')
const installedLock = path.join(root, 'node_modules', '.package-lock.json')
const mtime = (f) => {
  try {
    return fs.statSync(f).mtimeMs
  } catch {
    return 0
  }
}
if (!fs.existsSync(path.join(root, 'node_modules', 'electron', 'package.json'))) {
  log('第一次執行：安裝相依套件，約需數分鐘…')
  runNpm(INSTALL)
} else if (mtime(lockFile) > mtime(installedLock)) {
  log('套件清單已更新：安裝新版相依套件…')
  runNpm(INSTALL)
  // npm 沒有變更時不一定會改寫 .package-lock.json，手動更新時間，避免每次啟動都重裝
  try {
    const now = new Date()
    fs.utimesSync(installedLock, now, now)
  } catch {
    /* ignore */
  }
}

// 2. Electron 執行檔（npm install 的 postinstall 若被略過或中斷，這裡補下載）
const require = createRequire(import.meta.url)
let electronExe = ''
try {
  electronExe = require('electron')
} catch {
  /* ignore */
}
if (!electronExe || !fs.existsSync(electronExe)) {
  log('下載 Electron 執行檔…')
  runNode([path.join(root, 'node_modules', 'electron', 'install.js')])
  electronExe = require('electron')
}

if (args.includes('--dev')) {
  log('以開發模式啟動（Ctrl+C 結束）…')
  runNpm(['run', 'dev'])
  process.exit(0)
}

// 3. 原始碼比建置結果新時才重新建置
function newest(p) {
  if (!fs.existsSync(p)) return 0
  const st = fs.statSync(p)
  if (!st.isDirectory()) return st.mtimeMs
  let m = 0
  for (const e of fs.readdirSync(p)) m = Math.max(m, newest(path.join(p, e)))
  return m
}
const outputs = ['out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html'].map((f) => path.join(root, f))
const builtAt = Math.min(...outputs.map((f) => (fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0)))
const srcAt = Math.max(newest(path.join(root, 'src')), newest(path.join(root, 'electron.vite.config.ts')), newest(path.join(root, 'package.json')))
if (args.includes('--rebuild') || !builtAt || srcAt > builtAt) {
  log(builtAt ? '偵測到原始碼更新，重新建置…' : '第一次建置…')
  runNpm(['run', 'build'])
}

// 4. 啟動（不綁定主控台，關掉命令視窗也不影響程式）
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(electronExe, ['.'], { cwd: root, detached: true, stdio: 'ignore', env })
child.on('error', (e) => {
  log(`無法啟動：${e.message}`)
  process.exit(1)
})
child.unref()
log('已啟動。')
setTimeout(() => process.exit(0), 300)
