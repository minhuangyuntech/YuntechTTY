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

// 假的 Anthropic Messages API（SSE 串流）與 OpenRouter API，用來測試「設定 API Key → 測試連線 → 選模型 → 翻譯／摘要」整條流程
const aiCalls = []
const OR_MODELS = [
  ...['anthropic/claude-haiku-5-5', 'anthropic/claude-sonnet-5-5', 'anthropic/claude-opus-5-5'],
  ...['openai/gpt-5', 'openai/gpt-5-mini', 'openai/gpt-5-nano', 'google/gemini-2.5-flash', 'google/gemini-2.5-pro'],
  ...['mistralai/mistral-medium-3', 'mistralai/codestral-2508', 'deepseek/deepseek-v3.2', 'qwen/qwen3-235b-a22b', 'x-ai/grok-4-fast'],
  ...['z-ai/glm-4.6', 'moonshotai/kimi-k2', 'meta-llama/llama-4-maverick']
].map((id, i) => ({ id, name: id.split('/')[1], context_length: 128000 + i * 8000, pricing: { prompt: String((i + 1) * 1e-7), completion: String((i + 1) * 4e-7) } }))
OR_MODELS.push(
  { id: 'meta-llama/llama-4-scout:free', name: 'Meta: Llama 4 Scout (free)', context_length: 128000, pricing: { prompt: '0', completion: '0' } },
  { id: 'qwen/qwen3-coder:free', name: 'Qwen: Qwen3 Coder (free)', context_length: 262144, pricing: { prompt: '0', completion: '0' } }
)
const aiServer = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => (raw += c))
  req.on('end', () => {
    const body = JSON.parse(raw || '{}')
    const path = new URL(req.url, 'http://x').pathname
    const bearer = String(req.headers.authorization ?? '').replace(/^Bearer /, '')
    const userMsg = body.messages?.findLast?.((m) => m.role === 'user')?.content
    aiCalls.push({
      method: req.method,
      path,
      key: req.headers['x-api-key'] ?? bearer,
      model: body.model,
      title: req.headers['x-openrouter-title'],
      content: typeof userMsg === 'string' ? userMsg : JSON.stringify(userMsg ?? '')
    })
    const json = (code, d) => {
      res.writeHead(code, { 'content-type': 'application/json' })
      res.end(JSON.stringify(d))
    }
    if (path === '/v1/models') {
      if (req.headers['x-api-key'] !== 'sk-ant-e2e') return json(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } })
      return json(200, {
        data: [
          { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', type: 'model' },
          { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5', type: 'model' },
          { id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5', type: 'model' }
        ],
        has_more: false
      })
    }
    if (path === '/or/api/v1/models') return json(200, { data: OR_MODELS })
    if (path.startsWith('/or/')) {
      if (bearer !== 'sk-or-v1-e2e') return json(401, { error: { message: 'No auth credentials found', code: 401 } })
      if (path === '/or/api/v1/key') return json(200, { data: { label: 'sk-or-v1-e2e…', usage: 0.25, limit: 5, limit_remaining: 4.75, is_free_tier: false } })
      if (path === '/or/api/v1/chat/completions') {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        for (const t of ['（OpenRouter）', '代理已完成重構，', '42 項測試全部通過。']) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`)
        res.write('data: [DONE]\n\n')
        return res.end()
      }
      return json(404, { error: { message: 'not found' } })
    }
    if (req.headers['x-api-key'] !== 'sk-ant-e2e') {
      res.writeHead(401, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: 'invalid x-api-key' } }))
    }
    const sys = String(body.system)
    const isSummary = sys.includes('工作階段紀錄')
    let special = null
    if (sys.includes('"commands"'))
      special = JSON.stringify({
        commands: [
          { title: '列出大於 100MB 的檔案', command: 'find /var/log -type f -size +100M -exec ls -lh {} +', kind: 'shell', explanation: '- `-size +100M`：大於 100MB\n- `-exec ls -lh {} +`：顯示大小', risk: 'safe', sudo: false },
          { title: '直接刪除（請先確認）', command: 'sudo find /var/log -type f -size +100M -delete', kind: 'shell', explanation: '會**永久刪除**找到的檔案', risk: 'caution', sudo: true }
        ],
        notes: '建議先執行第一個指令確認清單。'
      })
    else if (sys.includes('一句話說明')) special = '## 一句話說明\n把 src 壓縮成 a.tar.gz，並排除 node_modules。\n## 相關範例\n```bash\ntar -tzvf a.tar.gz\n```'
    else if (sys.includes('說明文件')) special = '## 用途\n封存與壓縮檔案。\n## 常見範例\n```bash\ntar -czvf out.tar.gz dir/\n```'
    else if (sys.includes('追問')) {
      const q = (aiCalls.at(-1).content.split('【問題】').pop() ?? '').trim()
      special = q.includes('怎麼修') ? '在 `src/auth.ts` 補上 `export`：\n```ts\nexport function login() {}\n```' : '根據紀錄，測試失敗是因為 `src/auth.ts` 少了匯出。'
    } else if (sys.includes('終端機最近的輸出')) special = '## 發生什麼事\n找不到指令。\n## 建議解決步驟\n```bash\nsudo apt install foo\n```'
    const text = special ?? (isSummary
      ? '## 目標\n- 重構 `src/auth.ts`\n## 已完成\n- 新增單元測試\n## 目前狀態\n- 測試全數通過\n## 待辦與下一步\n- 更新文件\n## 需要你注意或決定的事\n- 無'
      : '代理已完成 `src/auth.ts` 的重構，42 項測試全部通過。')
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
  args: exe ? ['--no-sandbox', '--lang=zh-TW'] : ['--no-sandbox', '--lang=zh-TW', '.'],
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

  await step('終端機複製：Ctrl+C、工具列按鈕、tmux 滑鼠模式的拖曳選取', async () => {
    const clip = () => app.evaluate(({ clipboard }) => clipboard.readText())
    const setClip = (t) => app.evaluate(({ clipboard }, t) => clipboard.writeText(t), t)
    const focusTerm = () => win.locator('.term-host:visible').click({ position: { x: 600, y: 500 } })
    const dragSelect = async (needle, shift = false) => {
      const p = await win.evaluate((n) => window.__yt.locate(n), needle)
      if (!p) throw new Error('畫面上找不到 ' + needle)
      if (shift) await win.keyboard.down('Shift')
      await win.mouse.move(p.x, p.y)
      await win.mouse.down()
      await win.mouse.move((p.x + p.x2) / 2, p.y, { steps: 4 })
      await win.mouse.move(p.x2, p.y, { steps: 4 })
      await win.mouse.up()
      if (shift) await win.keyboard.up('Shift')
      await sleep(300)
    }
    const expectClip = async (want, what) => {
      const t0 = Date.now()
      let got = ''
      while (Date.now() - t0 < 3000) {
        got = (await clip()).trim()
        if (got === want) return
        await sleep(100)
      }
      throw new Error(`${what}：剪貼簿應為 ${JSON.stringify(want)}，實際 ${JSON.stringify(got)}`)
    }

    // 一般 shell：選取後 Ctrl+C、工具列按鈕
    await focusTerm()
    await win.keyboard.type('clear; echo COPYME-12345\n')
    await waitTerm(/^COPYME-12345$/m)
    await setClip('-')
    await dragSelect('COPYME-12345')
    await win.keyboard.press('Control+c')
    await expectClip('COPYME-12345', '一般 shell 選取後按 Ctrl+C')
    await setClip('-')
    await dragSelect('COPYME-12345')
    await win.locator('.term-toolbar button[title="複製選取內容"]:visible').click()
    await expectClip('COPYME-12345', '一般 shell 選取後按工具列的複製')
    // 沒有選取時，Ctrl+C 仍是中斷
    await focusTerm()
    await win.keyboard.type('sleep 30\n')
    await sleep(500)
    await win.keyboard.press('Control+c')
    await waitTerm(/sleep 30\s*\n\^C/, 5000)

    // tmux（mouse on）：拖曳由 tmux 選取，以 OSC 52 交回；之後的 Ctrl+C 視為複製、不中斷
    await win.keyboard.type('tmux new-session -s yt-copy \\; set-option mouse on\n')
    await waitTerm(/\[yt-copy\]/, 10000)
    await win.keyboard.type('clear; echo TMUXCOPY-777\n')
    await waitTerm(/^TMUXCOPY-777\s*$/m)
    await setClip('-')
    await dragSelect('TMUXCOPY-777')
    await expectClip('TMUXCOPY-777', 'tmux 拖曳選取（OSC 52）')
    await win.locator('.toast', { hasText: '已複製選取內容' }).waitFor({ timeout: 3000 })
    await shot('04b-tmux-copy')
    await setClip('-')
    await win.keyboard.press('Control+c')
    await expectClip('TMUXCOPY-777', 'tmux 拖曳後按 Ctrl+C')
    await sleep(300)
    if ((await termText()).includes('^C')) throw new Error('tmux 拖曳後的 Ctrl+C 不應送出中斷')
    await setClip('-')
    await win.locator('.term-toolbar button[title="複製選取內容"]:visible').click()
    await expectClip('TMUXCOPY-777', 'tmux 拖曳後按工具列的複製')
    // 按住 Shift 拖曳：由本程式選取
    await setClip('-')
    await dragSelect('TMUXCOPY-777', true)
    await win.keyboard.press('Control+c')
    await expectClip('TMUXCOPY-777', 'tmux 中按住 Shift 拖曳後按 Ctrl+C')
    await focusTerm()
    await win.keyboard.type('clear; tmux kill-session -t yt-copy\n')
    await waitTerm(/\[exited\]/, 10000)
    await win.keyboard.type('clear\n')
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

  await step('X11：測試本機 X 伺服器、啟用轉送、DISPLAY、啟動 xeyes、診斷', async () => {
    // 設定：測試本機 X 伺服器（E2E 在 Xvfb 中執行，YuntechTTY 與遠端程式共用同一個 X 伺服器）
    await win.keyboard.press('Control+,')
    const m = win.locator('.settings-modal')
    await m.getByRole('button', { name: /測試本機 X 伺服器/ }).click()
    const ok = m.locator('.probe-result.ok', { hasText: 'X.Org' })
    await ok.waitFor({ timeout: 10000 })
    await m.locator('h4', { hasText: '已知主機' }).scrollIntoViewIfNeeded()
    await win.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 12000 }).catch(() => undefined)
    await shot('17-x11-settings')
    await win.getByRole('button', { name: '完成' }).click()

    // 工具面板在上一步已開啟（Ctrl+4 是切換，再按會關閉）
    if (!(await win.locator('.tools-panel').isVisible())) await win.keyboard.press('Control+4')
    const sec = win.locator('.x11-section')
    // 在沒有 X11 的分頁執行圖形程式：分頁上方說明原因，按鈕可啟用 X11 並開新分頁
    await win.locator('.term-view:visible .term-host').click()
    await win.keyboard.type('xclock\n')
    const notice = win.locator('.term-view:visible .x11-notice')
    await notice.waitFor({ timeout: 10000 })
    if (!/沒有開啟 X11 轉送/.test(await notice.innerText())) throw new Error('notice: ' + (await notice.innerText()))
    await shot('17c-x11-notice')
    const tabsBefore = await win.locator('.tab').count()
    await notice.getByRole('button', { name: /啟用 X11 並開新分頁/ }).click()
    await win.waitForFunction((n) => document.querySelectorAll('.tab').length === n + 1, tabsBefore)
    await sec.scrollIntoViewIfNeeded()
    if (!(await sec.locator('input[type=checkbox]').isChecked())) throw new Error('x11 toggle not checked')
    // 新開的終端機分頁有 DISPLAY
    await sleep(1500)
    await win.locator('.term-view:visible .term-host').click()
    await win.keyboard.type('echo "DISP=[$DISPLAY]"\n')
    await waitTerm(/DISP=\[localhost:\d+\.0\]/)
    // 不開終端機，直接從工具面板啟動圖形程式
    await sec.getByRole('button', { name: 'xeyes', exact: true }).click()
    await sec.locator('.x11-app .chip.ok', { hasText: '執行中' }).waitFor({ timeout: 15000 })
    await win.locator('.sb-x11.on').waitFor({ timeout: 10000 })
    await sec.getByRole('button', { name: /診斷/ }).click()
    await sec.locator('.x11-checks li').nth(2).waitFor({ timeout: 30000 })
    if (await sec.locator('.x11-checks svg.err').count()) throw new Error('x11 diagnose: ' + (await sec.locator('.x11-checks').innerText()))
    await sec.locator('.x11-checks').scrollIntoViewIfNeeded()
    await win.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 12000 }).catch(() => undefined)
    await shot('17a-x11-tools')
    // 擷取整個 X 畫面：遠端的 xeyes 視窗出現在本機桌面
    try {
      execFileSync('import', ['-display', process.env.DISPLAY, '-window', 'root', join(SHOTS, '17b-x11-desktop.png')])
      log('shot', '17b-x11-desktop')
    } catch (e) {
      log('import failed', String(e).slice(0, 120))
    }
    await sec.locator('.x11-app button[title="停止程式"]').click()
    await sec.locator('.x11-app .chip', { hasText: '已結束' }).waitFor({ timeout: 15000 })
    // 關掉這一步開的終端機分頁，維持後續步驟的分頁數
    await win.locator('.term-view:visible .term-host').click()
    await win.keyboard.press('Control+Shift+W')
    await win.waitForFunction((n) => document.querySelectorAll('.tab').length === n, tabsBefore)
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

  await step('AI：輸入 API Key、測試連線、從下拉選單選模型', async () => {
    await win.keyboard.press('Control+,')
    await win.waitForSelector('.settings-modal')
    const m = win.locator('.settings-modal')
    await m.locator('input[placeholder="https://api.anthropic.com"]').fill(AI_BASE)
    // 錯誤的金鑰：顯示驗證失敗，不會儲存
    await m.locator('input[type=password]').fill('sk-ant-wrong')
    await m.getByRole('button', { name: /測試連線/ }).click()
    await m.locator('.probe-result.err', { hasText: '驗證失敗' }).waitFor({ timeout: 15000 })
    await m.locator('.chip', { hasText: '未設定' }).waitFor()
    // 正確的金鑰：連線成功後自動儲存，並載入模型清單
    await m.locator('input[type=password]').fill('sk-ant-e2e')
    await m.getByRole('button', { name: /測試連線/ }).click()
    await m.locator('.probe-result.ok', { hasText: '可用模型 3 個' }).waitFor({ timeout: 15000 })
    await m.locator('.chip.ok', { hasText: '已儲存' }).waitFor()
    const sel = m.locator('select.model-select')
    if ((await sel.locator('option').count()) !== 4) throw new Error('model options: ' + (await sel.locator('option').allTextContents()))
    await sel.selectOption('claude-opus-5-5')
    if ((await sel.inputValue()) !== 'claude-opus-5-5') throw new Error('select model failed')
    await sel.selectOption('claude-haiku-5-5')
    await m.getByRole('button', { name: /測試翻譯/ }).click()
    await m.locator('.hint-box', { hasText: '42 項測試全部通過' }).waitFor({ timeout: 15000 })
    await m.locator('.key-label').scrollIntoViewIfNeeded()
    await win.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 12000 }).catch(() => undefined)
    await shot('19-ai-settings')
  })

  await step('AI：OpenRouter 載入模型、篩選、測試連線與翻譯', async () => {
    const m = win.locator('.settings-modal')
    const provider = m.locator('select', { has: win.locator('option[value=openrouter]') })
    await provider.selectOption('openrouter')
    await m.locator('input[placeholder="https://openrouter.ai/api/v1"]').fill(AI_BASE + '/or/api/v1')
    // OpenRouter 的模型清單不需金鑰
    await m.getByRole('button', { name: /載入可用模型/ }).click()
    await m.locator('.probe-result.ok', { hasText: `已載入 ${OR_MODELS.length} 個模型` }).waitFor({ timeout: 15000 })
    const sel = m.locator('select.model-select')
    await m.locator('.model-filter').fill('free')
    const opts = (await sel.locator('option').allTextContents()).filter((t) => t.includes('/'))
    if (opts.length !== 2 || !opts.every((t) => t.includes('免費'))) throw new Error('free filter: ' + opts)
    await sel.selectOption('qwen/qwen3-coder:free')
    await m.locator('.muted', { hasText: '上下文 262K tokens' }).waitFor()
    await m.locator('input[type=password]').fill('sk-or-v1-e2e')
    await m.getByRole('button', { name: /測試連線/ }).click()
    await m.locator('.probe-result.ok', { hasText: '剩餘額度 $4.75' }).waitFor({ timeout: 15000 })
    await m.locator('.chip.ok', { hasText: '已儲存' }).waitFor()
    await m.locator('.model-filter').fill('')
    await m.getByRole('button', { name: /測試翻譯/ }).click()
    await m.locator('.hint-box', { hasText: '（OpenRouter）' }).waitFor({ timeout: 15000 })
    await m.locator('.key-label').scrollIntoViewIfNeeded()
    await win.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 12000 }).catch(() => undefined)
    await shot('19b-ai-openrouter')
    const chat = aiCalls.find((c) => c.path === '/or/api/v1/chat/completions')
    if (!chat || chat.model !== 'qwen/qwen3-coder:free' || chat.title !== 'YuntechTTY') throw new Error('unexpected OpenRouter call ' + JSON.stringify(chat))
    // 切回 Anthropic：模型清單從快取還原
    await provider.selectOption('anthropic')
    if ((await m.locator('select.model-select').inputValue()) !== 'claude-haiku-5-5') throw new Error('anthropic model not restored')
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
    const msgCalls = aiCalls.filter((c) => c.path === '/v1/messages')
    if (!msgCalls.length || !msgCalls.every((c) => c.key === 'sk-ant-e2e' && c.model === 'claude-haiku-5-5'))
      throw new Error('unexpected AI calls ' + JSON.stringify(msgCalls))
  })

  await step('AI：針對摘要追問（含先前的問答）', async () => {
    const box = win.locator('.ai-panel:visible .ai-ask textarea')
    await box.fill('測試為什麼失敗？')
    await box.press('Enter')
    await win.locator('.ai-panel:visible .ai-qa .ai-card.done', { hasText: '少了匯出' }).waitFor({ timeout: 20000 })
    // 第二個問題：送出的內容要包含紀錄、摘要、前一則問答與新問題
    await box.fill('要怎麼修？')
    await win.locator('.ai-panel:visible .ai-ask .btn-primary').click()
    await win.locator('.ai-panel:visible .ai-qa').nth(1).locator('.ai-card.done', { hasText: 'export' }).waitFor({ timeout: 20000 })
    const last = aiCalls.filter((c) => c.path === '/v1/messages').at(-1)
    for (const want of ['【工作階段紀錄】', '【摘要】', '## 待辦與下一步', '【先前的問答】', '問：測試為什麼失敗？', '少了匯出', '【問題】\n要怎麼修？'])
      if (!last.content.includes(want)) throw new Error(`追問內容缺少「${want}」`)
    if ((await box.inputValue()) !== '') throw new Error('送出後輸入框應清空')
    await sleep(300)
    await shot('21b-ai-followup')
  })

  await step('外觀：調整 AI 助理文字大小（設定與 Ctrl+滾輪）', async () => {
    const qPx = () => win.locator('.ai-panel:visible .ai-q').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
    const dockW = () => win.locator('.ai-dock:visible').evaluate((el) => el.getBoundingClientRect().width)
    if ((await qPx()) !== 13) throw new Error('預設 AI 助理文字應為 13px')
    const w0 = await dockW()
    await win.keyboard.press('Control+,')
    await win.waitForSelector('.settings-modal')
    const input = win.locator('.settings-modal label', { hasText: 'AI 助理文字大小' }).locator('input')
    await input.fill('17')
    await input.blur()
    await win.getByRole('button', { name: '完成', exact: true }).click()
    await sleep(300)
    if ((await qPx()) !== 17) throw new Error(`設定 17 後 AI 助理文字應為 17px，實際 ${await qPx()}`)
    if (!((await dockW()) > w0 + 50)) throw new Error('文字放大後 AI 助理面板應加寬')
    const sidePx = await win.locator('aside.side').evaluate((el) => parseFloat(getComputedStyle(el).fontSize)).catch(() => 13)
    if (sidePx !== 13) throw new Error(`左側面板不應改變：${sidePx}`)
    await shot('21c-ai-font-17')

    // 滑鼠在 AI 助理上，按住 Ctrl 往上捲 1 格 → 大 1 號
    const box = await win.locator('.ai-dock:visible').boundingBox()
    await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await win.keyboard.down('Control')
    await win.mouse.wheel(0, -100)
    await win.keyboard.up('Control')
    await sleep(300)
    if ((await qPx()) !== 18) throw new Error(`Ctrl+滾輪後應為 18px，實際 ${await qPx()}`)
    const saved = await win.evaluate(() => window.api.settings.get().then((s) => s.aiFontSize))
    if (saved !== 18) throw new Error(`Ctrl+滾輪調整後應存檔，實際 ${saved}`)

    await win.keyboard.press('Control+,')
    await win.locator('.settings-modal label', { hasText: 'AI 助理文字大小' }).locator('input').fill('13')
    await win.getByRole('button', { name: '完成', exact: true }).click()
    await sleep(200)
    if ((await qPx()) !== 13) throw new Error('還原後應為 13px')
  })

  await step('指令助手：用中文產生 Linux 指令並插入終端機', async () => {
    await win.locator('.tab', { hasText: '實驗室測試機' }).click()
    // 這個分頁在先前的斷線測試中被中斷，先重新連線
    await win.locator('.term-view:visible .term-toolbar .btn-primary').click()
    await waitTerm(/重新連線中[\s\S]*ytuser@vm/)
    await win.keyboard.press('Control+5')
    const p = win.locator('.cmd-panel')
    await p.waitFor()
    await p.locator('.cmd-tabs button', { hasText: '建議' }).click()
    await p.locator('textarea.cmd-ask').fill('找出 /var/log 中超過 100MB 的檔案')
    await p.getByRole('button', { name: /產生指令/ }).click()
    await p.locator('.cmd-card .risk-badge.caution').first().waitFor({ timeout: 20000 })
    await shot('22-cmd-suggest')
    await p.locator('.cmd-card').first().getByRole('button', { name: /插入/ }).click()
    await waitTerm(/find \/var\/log -type f -size \+100M -exec ls -lh/)
    await win.keyboard.press('Control+c')
    // 有風險的指令要先確認
    await p.locator('.cmd-card').nth(1).getByRole('button', { name: /執行/ }).click()
    await win.locator('.modal', { hasText: '執行前請確認' }).waitFor()
    await shot('23-cmd-confirm')
    await win.locator('.modal').getByRole('button', { name: '取消' }).click()
  })

  await step('指令助手：解釋指令、查詢遠端文件、Python pydoc、速查', async () => {
    const p = win.locator('.cmd-panel')
    await p.locator('.cmd-tabs button', { hasText: '解釋' }).click()
    await p.locator('textarea.cmd-ask').fill('tar -czvf a.tar.gz --exclude=node_modules src')
    await p.locator('.cmd-section .btn-primary', { hasText: '解釋' }).click()
    await p.locator('.md-code-wrap').first().waitFor({ timeout: 20000 })
    await p.locator('.cmd-tabs button', { hasText: '文件' }).click()
    await p.locator('.cmd-section input').fill('tar')
    await p.getByRole('button', { name: /查詢/ }).click()
    await p.locator('.doc-text').waitFor({ timeout: 20000 })
    await p.getByRole('button', { name: /AI 中文重點整理/ }).click()
    await p.locator('.cmd-card .md-h2', { hasText: '用途' }).waitFor({ timeout: 20000 })
    await shot('24-cmd-doc')
    await p.locator('.seg button', { hasText: 'Python' }).click()
    await p.locator('.cmd-section input').fill('json.dumps')
    await p.getByRole('button', { name: /查詢/ }).click()
    await p.locator('.chip', { hasText: 'pydoc' }).waitFor({ timeout: 20000 })
    await p.locator('.cmd-tabs button', { hasText: '速查' }).click()
    await p.locator('.seg button', { hasText: 'Linux' }).click()
    await p.locator('.cmd-section input').fill('port')
    await p.locator('.cheat-row', { hasText: 'ss -tlnp' }).hover()
    await p.locator('.cheat-row', { hasText: 'ss -tlnp' }).locator('button[title^="插入"]').click()
    await waitTerm(/ss -tlnp/)
    await shot('25-cmd-cheat')
    await win.keyboard.press('Control+c')
  })

  await step('介面語言：English／日本語／简体中文，再改回跟隨系統', async () => {
    const CHECK = { en: ['Settings', 'Done'], ja: ['設定', '完了'], 'zh-CN': ['设置', '完成'] }
    for (const [lang, [title, done]] of Object.entries(CHECK)) {
      await win.keyboard.press('Control+,')
      await win.waitForSelector('.settings-modal')
      await win.locator('.settings-modal select').first().selectOption(lang)
      await win.getByRole('button', { name: done, exact: true }).waitFor({ timeout: 5000 })
      await win.locator('.settings-modal .modal-head h3', { hasText: title }).waitFor({ timeout: 5000 })
      await shot(`26-lang-${lang}-settings`)
      await win.getByRole('button', { name: done, exact: true }).click()
      if (!(await win.locator('.tools-panel').isVisible())) await win.keyboard.press('Control+4')
      await sleep(300)
      await shot(`26-lang-${lang}`)
    }
    await win.keyboard.press('Control+,')
    await win.locator('.settings-modal select').first().selectOption('auto')
    await win.getByRole('button', { name: '完成', exact: true }).waitFor({ timeout: 5000 })
    await win.locator('.settings-modal .modal-head h3', { hasText: '設定' }).waitFor({ timeout: 5000 })
    await win.getByRole('button', { name: '完成', exact: true }).click()
  })

  await step('外觀：調整左側面板文字大小（設定與 Ctrl+滾輪）', async () => {
    const sidePx = () => win.locator('aside.side').evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
    const titlePx = () => win.locator('aside.side .panel-title').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
    await win.keyboard.press('Control+2')
    await win.waitForSelector('aside.side .panel-title')
    const base = await titlePx()
    if ((await sidePx()) !== 13) throw new Error('預設左側文字大小應為 13px')

    await win.keyboard.press('Control+,')
    await win.waitForSelector('.settings-modal')
    const input = win.locator('.settings-modal label', { hasText: '左側面板文字大小' }).locator('input')
    await input.fill('18')
    await input.blur()
    await shot('27-side-font-settings')
    await win.getByRole('button', { name: '完成', exact: true }).click()
    await sleep(200)
    if ((await sidePx()) !== 18) throw new Error(`設定 18 後左側文字應為 18px，實際 ${await sidePx()}`)
    const scaled = await titlePx()
    if (Math.abs(scaled - (base * 18) / 13) > 0.1) throw new Error(`面板標題應等比例放大：${base} → ${scaled}`)
    // 終端機分頁不受影響
    const tabPx = await win.locator('.tab-title').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
    if (tabPx !== 13) throw new Error(`分頁標題不應改變：${tabPx}`)
    await shot('27-side-font-18')
    // 其他面板也看一下放大後的版面
    for (const [key, name] of [['1', 'sessions'], ['3', 'agents'], ['4', 'tools'], ['5', 'commands']]) {
      await win.keyboard.press(`Control+${key}`)
      await sleep(300)
      await shot(`27-side-font-18-${name}`)
    }
    await win.keyboard.press('Control+2')
    await sleep(200)

    // 滑鼠在左側面板上，按住 Ctrl 往下捲 2 格 → 小 2 號
    const box = await win.locator('aside.side').boundingBox()
    await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await win.keyboard.down('Control')
    await win.mouse.wheel(0, 100)
    await sleep(100)
    await win.mouse.wheel(0, 100)
    await win.keyboard.up('Control')
    await sleep(300)
    if ((await sidePx()) !== 16) throw new Error(`Ctrl+滾輪後應為 16px，實際 ${await sidePx()}`)
    const saved = await win.evaluate(() => window.api.settings.get().then((s) => s.sideFontSize))
    if (saved !== 16) throw new Error(`Ctrl+滾輪調整後應存檔，實際 ${saved}`)

    // 還原
    await win.keyboard.press('Control+,')
    await win.locator('.settings-modal label', { hasText: '左側面板文字大小' }).locator('input').fill('13')
    await win.getByRole('button', { name: '完成', exact: true }).click()
    await sleep(200)
    if ((await sidePx()) !== 13) throw new Error('還原後應為 13px')
  })

  await step('設定與淺色主題', async () => {
    await win.keyboard.press('Control+,')
    await win.waitForSelector('.settings-modal')
    await shot('17-settings')
    await win.locator('.settings-modal select:has(option[value="light"])').selectOption('light')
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
