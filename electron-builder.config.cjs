// electron-builder 設定（JS 格式，才能使用 electronDist hook）
const fs = require('node:fs')
const path = require('node:path')

/**
 * 打包「本機同平台、同架構」時，直接重用 npm install 已下載的 node_modules/electron/dist，
 * 不必再從 GitHub 下載一次 Electron（網路慢時常因 10 分鐘逾時而失敗）。
 * 其他平台／架構（例如在 x64 上打包 arm64）才會走正常下載流程，可用 ELECTRON_MIRROR 指定鏡像站。
 */
function localElectronDist(opts) {
  try {
    const pkg = require('./node_modules/electron/package.json')
    const dist = path.join(__dirname, 'node_modules', 'electron', 'dist')
    const sameTarget = opts.platformName === process.platform && opts.arch === process.arch
    const exe = process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app' : 'electron'
    if (sameTarget && pkg.version === opts.version && fs.existsSync(path.join(dist, exe))) {
      console.log(`  • 使用本機 Electron ${pkg.version}（${dist}），略過下載`)
      return dist
    }
  } catch {
    /* 找不到就改用下載 */
  }
  return null
}

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'tw.edu.yuntech.yuntechtty',
  productName: 'YuntechTTY',
  copyright: 'Copyright © 2026 YuntechTTY contributors',
  directories: { buildResources: 'build', output: 'release/${version}' },
  files: ['out/**', 'resources/**', 'package.json', '!**/*.map'],
  // ssh2 的原生加速模組是選用的，未編譯時會自動改用純 JavaScript，因此不需要針對 Electron 重新編譯
  npmRebuild: false,
  // Electron Fuses：關閉打包後用不到、卻可能被濫用的能力
  // - runAsNode／NODE_OPTIONS／--inspect：避免他人把 YuntechTTY 當成 Node 直譯器或附加除錯器，讀取記憶體中的密碼
  // - 只從 app.asar 載入並驗證完整性（Windows、macOS）：避免程式碼被替換
  // 以 Playwright 測試打包版時需要 --inspect，可設 YT_NO_FUSES=1 暫時關閉
  electronFuses: process.env.YT_NO_FUSES
    ? null
    : {
        runAsNode: false,
        enableCookieEncryption: true,
        enableNodeOptionsEnvironmentVariable: false,
        enableNodeCliInspectArguments: false,
        enableEmbeddedAsarIntegrityValidation: true,
        onlyLoadAppFromAsar: true
      },
  electronDist: localElectronDist,
  // 使用本機 Electron 時會連同 default_app.asar 一起複製，打包後移除
  afterPack: async (ctx) => {
    const candidates = [
      path.join(ctx.appOutDir, 'resources', 'default_app.asar'),
      path.join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.app`, 'Contents', 'Resources', 'default_app.asar')
    ]
    for (const f of candidates) fs.rmSync(f, { force: true })
  },
  win: {
    // 預設只打包 x64；ARM 版 Windows 請用 npm run dist:win:arm64
    target: [
      { target: 'nsis', arch: ['x64'] },
      { target: 'portable', arch: ['x64'] }
    ]
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    shortcutName: 'YuntechTTY',
    artifactName: '${productName}-Setup-${version}-${arch}.${ext}'
  },
  portable: { artifactName: '${productName}-Portable-${version}.${ext}' },
  mac: {
    target: [{ target: 'dmg', arch: ['x64', 'arm64'] }],
    category: 'public.app-category.developer-tools',
    // 沒有 Apple 開發者憑證時改用 ad-hoc 簽章：Electron Fuses 會改動執行檔，
    // 不重新簽章的話，Apple 晶片的 Mac 會直接拒絕執行（顯示「已損毀」）。
    // 有憑證時（設定 CSC_LINK 或 CSC_NAME）交給 electron-builder 自動尋找。
    identity: process.env.CSC_LINK || process.env.CSC_NAME ? undefined : '-',
    // ad-hoc 簽章搭配 hardened runtime 會因程式庫驗證而無法啟動；未公證時也用不到
    hardenedRuntime: !!(process.env.CSC_LINK || process.env.CSC_NAME),
    artifactName: '${productName}-${version}-${arch}.${ext}'
  },
  linux: {
    target: ['AppImage', 'deb'],
    category: 'Development',
    maintainer: 'YuntechTTY contributors <yuntechtty@users.noreply.github.com>',
    synopsis: 'SSH terminal, SFTP file manager and AI coding agent console',
    artifactName: '${productName}-${version}-${arch}.${ext}'
  }
}
