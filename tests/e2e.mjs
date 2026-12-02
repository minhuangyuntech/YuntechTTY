// E2E：以 Playwright 啟動打包前的 Electron，對本機測試 sshd 跑完整流程並截圖。
// 用法：xvfb-run -a node tests/e2e.mjs   （需先 npm run build，並啟動測試 sshd，見 tests/README.md）
import { _electron as electron } from 'playwright-core'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import * as http from 'node:http'

const require = createRequire(import.meta.url)
const SHOTS = process.env.YT_SHOTS || join(process.cwd(), 'test-results')
mkdirSync(SHOTS, { recursive: true })
const PORT = process.env.YT_TEST_PORT || '2222'
const userData = mkdtempSync(join(tmpdir(), 'yt-e2e-'))

const log = (...a) => console.log('[e2e]', ...a)

// 假的 Anthropic Messages API（SSE 串流），用來測試「設定 API Key → 翻譯／摘要」整條流程
const aiCalls = []
const aiServer = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => (raw += c))
  req.on('end', () => {
    const body = JSON.parse(raw || '{}')
    aiCalls.push({ key: req.headers['x-api-key'], model: body.model })
    if (req.headers['x-api-key'] !== 'sk-ant-e2e') {
      res.writeHead(401, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: 'invalid x-api-key' } }))
    }
    const isSummary = String(body.system).includes('摘要')
    const text = isSummary
      ? '## 目標\n- 重構 `src/auth.ts`\n## 已完成\n- 新增單元測試\n## 目前狀態\n- 測試全數通過\n## 待辦與下一步\n- 更新文件\n## 需要你注意或決定的事\n- 無'
      : '代理已完成 `src/auth.ts` 的重構，42 項測試全部通過。'
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const parts = text.match(/[\s\S]{1,8}/g)
    let i = 0
    const tick = () => {
      if (i < parts.length) {
        res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: parts[i++] } })}\n\n`)
        setTimeout(tick, 15)
      } else {
        res.write(`event: message_stop\ndata: {"type":"message_stop"}\n\n`)
        res.end()
      }
    }
    tick()
  })
})
await new Promise((r) => aiServer.listen(0, '127.0.0.1', r))
const AI_BASE = `http://127.0.0.1:${aiServer.address().port}`
const asYt = (args, input) => execFileSync('sudo', ['-u', 'ytuser', ...args], { input })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// YT_E2E_EXE 可指定打包後的執行檔，直接測試發行版本
const exe = process.env.YT_E2E_EXE
const app = await electron.launch({
  executablePath: exe || require('electron'),
  args: exe ? ['--no-sandbox'] : ['--no-sandbox', '.'],
  env: { ...process.env, YT_USER_DATA: userData, YT_NO_CONFIRM_QUIT: '1', YT_ALLOW_MULTI: '1' }
})
const win = await app.firstWindow()
await win.setViewportSize?.({ width: 1440, height: 900 }).catch(() => {})
const errors = []
win.on('pageerror', (e) => errors.push(String(e)))
win.on('console', (m) => m.type() === 'error' && errors.push(m.text()))

const shot = async (name) => {
  await sleep(350)
  await win.screenshot({ path: join(SHOTS, name + '.png') })
  log('shot', name)
}
const termText = () => win.evaluate(() => window.__yt.text())
async function waitTerm(re, ms = 10000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const t = await termText()
    if (re.test(t)) return t
    await sleep(150)
  }
  throw new Error('terminal text not found: ' + re + '\n---\n' + (await termText()).slice(-1500))
}
const step = async (name, fn) => {
  log('▶', name)
  await fn()
}

try {
  await win.waitForSelector('.welcome', { timeout: 20000 })
  await shot('01-welcome')

  await step('建立連線設定並連線', async () => {
    await win.getByRole('button', { name: '新增連線' }).first().click()
    const m = win.locator('.profile-modal')
    await m.locator('input').nth(0).fill('127.0.0.1')
    await m.locator('input[type=number]').first().fill(PORT)
    await m.locator('input').nth(2).fill('ytuser')
    await m.locator('input').nth(3).fill('實驗室測試機')
    await m.locator('select').first().selectOption('password')
    await m.locator('input[type=password]').first().fill('ytpass123')
    await m.locator('.swatch').nth(1).click()
    await shot('02-profile-dialog')
    await m.getByRole('button', { name: '儲存並連線' }).click()
    await win.waitForSelector('.hostkey-modal', { timeout: 15000 })
    await shot('03-hostkey')
    await win.getByRole('button', { name: '信任並記住' }).click()
    await waitTerm(/ytuser@/)
  })

  await step('終端機輸入與中文', async () => {
    await win.locator('.term-host').first().click()
    await win.keyboard.type('echo "hello-$((6*7)) 中文測試"\n')
    await waitTerm(/hello-42 中文測試/)
    await shot('04-terminal')
  })

  await step('sudo 提示偵測並填入', async () => {
    await win.keyboard.type('sudo -k; sudo whoami\n')
    await win.waitForSelector('.prompt-bar', { timeout: 10000 })
    await shot('05-sudo-prompt')
    await win.locator('.prompt-bar .btn-primary').click()
    await waitTerm(/\nroot\s*\n/)
  })

  await step('檔案面板與編輯器', async () => {
    await win.keyboard.press('Control+2')
    await win.waitForSelector('.files-panel .file-row')
    await win.locator('.file-row', { hasText: 'proj' }).dblclick()
    await win.locator('.file-row', { hasText: 'demo' }).dblclick()
    await win.locator('.file-row', { hasText: 'readme.txt' }).waitFor()
    await shot('06-files')
    await win.locator('.file-row', { hasText: 'readme.txt' }).dblclick()
    await win.waitForSelector('.editor-view .monaco-editor', { timeout: 15000 })
    await win.locator('.editor-view .monaco-editor .view-lines').first().click()
    await win.keyboard.press('Control+End')
    await win.keyboard.type('新增一行 from YuntechTTY\n')
    await shot('07-editor-dirty')
    await win.keyboard.press('Control+s')
    await win.waitForSelector('.toast.success', { timeout: 10000 })
  })

  await step('權限不足時改用 sudo 儲存', async () => {
    await win.locator('.path-input').fill('/etc')
    await win.locator('.path-input').press('Enter')
    await win.locator('.file-row', { hasText: 'yt-test.conf' }).dblclick()
    await win.waitForSelector('.editor-view:visible .monaco-editor', { timeout: 15000 })
    await sleep(500)
    await win.locator('.editor-view:visible .view-lines').first().click()
    await win.keyboard.press('Control+End')
    await win.keyboard.type('# edited by e2e\n')
    await win.keyboard.press('Control+s')
    await win.waitForSelector('.modal', { timeout: 10000 })
    await shot('08-sudo-save-confirm')
    await win.getByRole('button', { name: '以 sudo 儲存' }).click()
    await win.waitForSelector('.toast.success >> text=已儲存 yt-test.conf', { timeout: 15000 })
    await shot('09-sudo-saved')
  })

  await step('AI 代理面板', async () => {
    await win.keyboard.press('Control+3')
    await win.waitForSelector('.agent-card .chip.ok', { timeout: 20000 })
    await sleep(500)
    await shot('10-agents')
    const card = win.locator('.agent-card', { hasText: 'Claude Code' })
    await card.getByRole('button', { name: '啟動' }).click()
    await waitTerm(/fake claude/, 15000)
    await shot('11-agent-tab')
    await win.locator('.composer textarea').fill('請幫我說明這個專案的架構，並列出待辦事項')
    await win.locator('.composer textarea').press('Control+Enter')
    await waitTerm(/請幫我說明這個專案的架構/)
    await shot('12-agent-composer-sent')
  })

  await step('root shell 與 sudo 執行', async () => {
    await win.keyboard.press('Control+4')
    await win.getByRole('button', { name: /開啟 root shell/ }).click()
    await sleep(2500)
    await win.locator('.term-view:visible .term-host').click()
    await win.keyboard.type('echo ROOTUID=$(id -u)\n')
    await waitTerm(/ROOTUID=0/)
    await shot('13-root-shell')
    await win.getByRole('button', { name: /以 sudo 執行指令/ }).click()
    await win.locator('.sudo-input input').fill('id; ls /root')
    await win.locator('.sudo-input input').press('Enter')
    await win.waitForSelector('.sudo-out >> text=結束代碼 0', { timeout: 15000 })
    await shot('14-sudo-run')
    await win.getByRole('button', { name: '關閉' }).last().click()
  })

  await step('連接埠轉送', async () => {
    const f = win.locator('.fwd-form input')
    await f.nth(0).fill('18282')
    await f.nth(2).fill('18080')
    await f.nth(2).press('Enter')
    await win.waitForSelector('.fwd-row', { timeout: 10000 })
    const r = await fetch('http://127.0.0.1:18282/').then((x) => x.status)
    if (r !== 200) throw new Error('forward http status ' + r)
    await shot('15-tools-forward')
  })

  await step('斷線後重新連線並自動接回 tmux 中的代理', async () => {
    await win.keyboard.press('Control+1')
    await win.locator('.profile-row').first().click({ button: 'right' })
    await win.getByRole('button', { name: '中斷連線' }).click()
    await win.locator('.tab', { hasText: 'Claude Code' }).click()
    await win.waitForSelector('.term-view:visible >> text=重新連線', { timeout: 10000 })
    await shot('16a-disconnected')
    await win.locator('.term-view:visible .term-toolbar .btn-primary').click()
    await waitTerm(/yt-claude/, 15000)
    await sleep(800)
    await shot('16b-reattached')
  })

  await step('AI：在設定填入 API Key 並測試', async () => {
    await win.keyboard.press('Control+,')
    await win.waitForSelector('.settings-modal')
    const m = win.locator('.settings-modal')
    await m.locator('input[type=password]').fill('sk-ant-e2e')
    await m.getByRole('button', { name: '儲存', exact: true }).click()
    await m.locator('.chip.ok', { hasText: '已儲存' }).waitFor()
    await m.locator('input[placeholder="https://api.anthropic.com"]').fill(AI_BASE)
    await m.getByRole('button', { name: /測試翻譯/ }).click()
    await m.locator('.hint-box', { hasText: '42 項測試全部通過' }).waitFor({ timeout: 15000 })
    await m.locator('.key-label').scrollIntoViewIfNeeded()
    await shot('19-ai-settings')
    await win.getByRole('button', { name: '完成' }).click()
  })

  await step('AI：自動翻譯 Claude Code 新回覆為繁體中文', async () => {
    asYt(['bash', '-c', 'rm -rf ~/.claude/projects/-etc && mkdir -p ~/.claude/projects/-etc'])
    await win.locator('.tab', { hasText: 'Claude Code' }).click()
    await win.locator('.term-view:visible button[title^="AI 助理"]').click()
    await win.locator('.ai-panel:visible').waitFor()
    await win.locator('.ai-panel:visible .ai-actions input[type=checkbox]').check()
    await sleep(1500)
    const line = JSON.stringify({
      type: 'assistant',
      cwd: '/etc',
      message: { id: 'e2e1', role: 'assistant', content: [{ type: 'text', text: 'I refactored `src/auth.ts` and all 42 tests pass.' }] }
    })
    asYt(['tee', '-a', '/home/ytuser/.claude/projects/-etc/e2e.jsonl'], line + '\n')
    await win.locator('.ai-panel:visible .ai-card.done', { hasText: '42 項測試全部通過' }).waitFor({ timeout: 20000 })
    await shot('20-ai-translate')
  })

  await step('AI：產生工作階段摘要', async () => {
    await win.locator('.ai-panel:visible .seg button', { hasText: '摘要' }).click()
    await win.getByRole('button', { name: /產生 AI 摘要/ }).click()
    await win.locator('.ai-panel:visible .md-h2', { hasText: '待辦與下一步' }).waitFor({ timeout: 20000 })
    await sleep(400)
    await shot('21-ai-summary')
    if (!aiCalls.every((c) => c.key === 'sk-ant-e2e' && c.model === 'claude-haiku-5-5')) throw new Error('unexpected AI calls ' + JSON.stringify(aiCalls))
  })

  await step('設定與淺色主題', async () => {
    await win.keyboard.press('Control+,')
    await win.waitForSelector('.settings-modal')
    await shot('17-settings')
    await win.locator('.settings-modal select').first().selectOption('light')
    await win.getByRole('button', { name: '完成' }).click()
    await win.keyboard.press('Control+2')
    await shot('18-light-theme')
  })

  log('page errors:', errors.length ? errors : 'none')
  log('ALL STEPS PASSED')
} catch (e) {
  console.error('[e2e] FAILED:', e)
  await win.screenshot({ path: join(SHOTS, 'zz-failure.png') }).catch(() => {})
  log('page errors:', errors)
  process.exitCode = 1
} finally {
  await app.close().catch(() => {})
  aiServer.close()
}
