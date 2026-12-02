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

function run(cmd, cmdArgs) {
  const r = spawnSync(cmd, cmdArgs, { stdio: 'inherit', shell: isWin })
  if (r.status !== 0) {
    log(`執行失敗：${cmd} ${cmdArgs.join(' ')}`)
    process.exit(r.status ?? 1)
  }
}

const [major] = process.versions.node.split('.').map(Number)
if (major < 20) {
  log(`需要 Node.js 20 以上（目前為 ${process.version}），請到 https://nodejs.org/ 安裝 22 LTS。`)
  process.exit(1)
}

// 1. 相依套件
if (!fs.existsSync(path.join(root, 'node_modules', 'electron', 'package.json'))) {
  log('第一次執行：安裝相依套件，約需數分鐘…')
  run(npm, ['install'])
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
  run(process.execPath, [path.join('node_modules', 'electron', 'install.js')])
  electronExe = require('electron')
}

if (args.includes('--dev')) {
  log('以開發模式啟動（Ctrl+C 結束）…')
  run(npm, ['run', 'dev'])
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
  run(npm, ['run', 'build'])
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
