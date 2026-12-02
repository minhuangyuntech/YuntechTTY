/**
 * 整合測試：需要本機測試 sshd（見 tests/README.md）。
 * 環境變數 YT_TEST_SSH=1 時才執行，避免在沒有測試伺服器的機器上失敗。
 */
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildAgentCommand, posix } from '@shared/shell'
import type { ActiveForward, HostKeyDecision, PromptKind, TermExitInfo } from '@shared/types'
import type { KnownHostEntry, UiBridge } from '../src/main/core/connection'
import { Core, type ResolvedProfile } from '../src/main/core/manager'
import { detectPrompt } from '../src/main/core/terminal'

const RUN = process.env.YT_TEST_SSH === '1'
const HOST = '127.0.0.1'
const PORT = Number(process.env.YT_TEST_PORT || 2222)
const USER = 'ytuser'
const PASS = 'ytpass123'
const KEY = process.env.YT_TEST_KEY || new URL('./.keys/id_ed25519', import.meta.url).pathname

class FakeUi implements UiBridge {
  hostDecision: HostKeyDecision = 'save'
  secrets: (string | null)[] = []
  asked: string[] = []
  confirmAnswer = true
  hostAsks = 0
  async verifyHostKey(): Promise<HostKeyDecision> {
    this.hostAsks++
    return this.hostDecision
  }
  async askSecret(req: { title: string; error?: string }) {
    this.asked.push(req.title + (req.error ? '!' : ''))
    const v = this.secrets.shift()
    if (v === undefined || v === null) return null
    return { value: v, remember: false }
  }
  async askKbdInt(_req: { prompts: { prompt: string }[] }): Promise<string[] | null> {
    return null
  }
  async confirm() {
    return this.confirmAnswer
  }
}

function makeCore(profiles: Record<string, Partial<ResolvedProfile>>, ui: FakeUi) {
  const known = new Map<string, KnownHostEntry>()
  const events = {
    data: new Map<string, string>(),
    exits: new Map<string, TermExitInfo>(),
    prompts: [] as [string, PromptKind | null][],
    forwards: [] as ActiveForward[],
    sudo: [] as string[]
  }
  const core = new Core(
    {
      connStatus: () => undefined,
      termData: (id, d) => events.data.set(id, (events.data.get(id) ?? '') + d.toString('utf8')),
      termExit: (id, info) => events.exits.set(id, info),
      termPrompt: (id, k) => events.prompts.push([id, k]),
      transfer: () => undefined,
      forwards: (l) => (events.forwards = l),
      sudoRun: (e) => events.sudo.push(`${e.type}:${e.data ?? e.code}`)
    },
    {
      ui,
      knownHosts: { get: (k) => known.get(k), set: (k, v) => known.set(k, v) },
      disableAgent: true,
      sshDir: '/nonexistent',
      profiles: {
        resolve: (id) =>
          ({
            profileId: id,
            title: id,
            host: HOST,
            port: PORT,
            username: USER,
            auth: 'password',
            sudoUseLoginPassword: true,
            ...profiles[id]
          }) as ResolvedProfile,
        remember: () => undefined,
        touch: () => undefined
      }
    }
  )
  return { core, events, known }
}

async function waitFor(fn: () => boolean, ms = 8000): Promise<void> {
  const t0 = Date.now()
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('waitFor timeout')
    await new Promise((r) => setTimeout(r, 50))
  }
}

describe('prompt detection', () => {
  it('detects sudo prompts in English and Chinese', () => {
    expect(detectPrompt('foo\n[sudo] password for ytuser: ')).toBe('sudo')
    expect(detectPrompt('[sudo] ytuser 的密碼：')).toBe('sudo')
    expect(detectPrompt('Password: ')).toBe('password')
    expect(detectPrompt('password for x: done\n$ ')).toBe(null)
  })
  it('builds tmux agent command', () => {
    const c = buildAgentCommand({ command: 'claude', args: '--continue', cwd: "/home/a b/it's", tmuxSession: 'yt-claude-x' })
    expect(c).toContain("tmux has-session -t '=yt-claude-x'")
    expect(c).toContain("-c '/home/a b/it'\\''s'")
    expect(c).toContain("send-keys 'claude --continue' Enter")
    expect(posix.join('/a/b', '../c')).toBe('/a/c')
  })
})

describe.skipIf(!RUN)('SSH core (needs test sshd)', () => {
  const ui = new FakeUi()
  const { core, events, known } = makeCore(
    {
      pw: { auth: 'password', password: PASS },
      key: { auth: 'key', keyPath: KEY, password: undefined },
      ask: { auth: 'password' },
      jumped: {
        auth: 'password',
        password: PASS,
        jump: { title: 'jump', host: HOST, port: PORT, username: USER, auth: 'password', password: PASS, sudoUseLoginPassword: true }
      },
      kbd: { auth: 'password', port: Number(process.env.YT_TEST_KBD_PORT || 0) }
    },
    ui
  )

  beforeAll(async () => {
    await core.openConnection('pw', 'c1')
    // 重設測試資料，讓測試可重複執行
    await core.exec(
      'c1',
      `rm -rf ~/proj/demo ~/proj/upme ~/proj/tmpops; mkdir -p ~/proj/demo; echo 'hello world' > ~/proj/demo/readme.txt; printf '\\244\\244\\244\\345\\264\\372\\270\\325\\n' > ~/proj/demo/big5.txt`
    )
  })
  afterAll(() => {
    core.closeAll()
  })

  it('connects with password, saves host key, knows home dir', () => {
    const info = core.connInfo('c1')
    expect(info.status).toBe('connected')
    expect(info.homeDir).toBe('/home/ytuser')
    expect(known.get(`${HOST}:${PORT}`)?.fingerprint).toMatch(/^SHA256:/)
    expect(ui.hostAsks).toBe(1)
  })

  it('connects with encrypted private key (asks passphrase) and reuses known host', async () => {
    ui.secrets = ['wrongpass', 'keypass']
    ui.asked = []
    await core.openConnection('key', 'c2')
    expect(core.connInfo('c2').status).toBe('connected')
    expect(ui.asked).toEqual(['私鑰密碼片語', '私鑰密碼片語!'])
    expect(ui.hostAsks).toBe(1)
    core.closeConnection('c2')
  })

  it('retries wrong password then succeeds', async () => {
    ui.secrets = ['bad', PASS]
    ui.asked = []
    await core.openConnection('ask', 'c3')
    expect(ui.asked).toEqual(['登入密碼', '登入密碼!'])
    core.closeConnection('c3')
  })

  it('cancel password prompt aborts with CANCELED', async () => {
    ui.secrets = [null]
    await expect(core.openConnection('ask', 'c4')).rejects.toThrow(/CANCELED/)
  })

  it('rejecting a changed host key aborts', async () => {
    known.set(`${HOST}:${PORT}`, { ...known.get(`${HOST}:${PORT}`)!, key: 'AAAA', fingerprint: 'SHA256:old' })
    ui.hostDecision = 'reject'
    await expect(core.openConnection('pw', 'c5')).rejects.toThrow(/HOSTKEY/)
    ui.hostDecision = 'save'
    await core.openConnection('pw', 'c5')
    core.closeConnection('c5')
  })

  it('connects through a jump host (ProxyJump)', async () => {
    await core.openConnection('jumped', 'cj')
    const r = await core.exec('cj', 'echo via-jump $SSH_CONNECTION')
    expect(r.stdout).toMatch(/^via-jump 127\.0\.0\.1/)
    core.closeConnection('cj')
  })

  it.skipIf(!process.env.YT_TEST_KBD_PORT)('keyboard-interactive only server (PAM)', async () => {
    const kui = ui
    const orig = kui.askKbdInt
    let asked = 0
    kui.askKbdInt = async (req: { prompts: { prompt: string }[] }) => {
      asked++
      expect(req.prompts[0].prompt).toMatch(/assword/)
      return [PASS]
    }
    known.clear()
    await core.openConnection('kbd', 'ck')
    expect(asked).toBe(1)
    expect(core.connInfo('ck').status).toBe('connected')
    // kbd 輸入的密碼也會拿來當 sudo 預設密碼
    const r = await core.conn('ck').sudoExec('id -u')
    expect(r.stdout.toString().trim()).toBe('0')
    core.closeConnection('ck')
    kui.askKbdInt = orig
  })

  it('opens a shell, runs initial command, resizes', async () => {
    await core.openTerminal('c1', 't1', { cols: 100, rows: 30, initialCommand: 'echo YT_$((40+2)); stty size' })
    await waitFor(() => /YT_42/.test(events.data.get('t1') ?? ''))
    await waitFor(() => /30 100/.test(events.data.get('t1') ?? ''))
    core.termResize('t1', 120, 40)
    core.termWrite('t1', 'stty size\r')
    await waitFor(() => /40 120/.test(events.data.get('t1') ?? ''))
  })

  it('detects sudo prompt in terminal and fills login password', async () => {
    events.prompts = []
    core.termWrite('t1', 'sudo -k; sudo -p "[sudo] password for ytuser: " whoami\r')
    await waitFor(() => events.prompts.some(([id, k]) => id === 't1' && k === 'sudo'))
    const ok = await core.termFill('t1', 'sudo')
    expect(ok).toBe(true)
    await waitFor(() => /\nroot\r?\n/.test(events.data.get('t1') ?? ''))
    await new Promise((r) => setTimeout(r, 3300))
    expect(core.connInfo('c1').sudoCached).toBe(true)
  })

  it('auto-fills sudo -i root shell', async () => {
    await core.openTerminal('c1', 't2', { cols: 80, rows: 24, initialCommand: 'sudo -k; sudo -i', autoSudo: true })
    await new Promise((r) => setTimeout(r, 1500))
    core.termWrite('t2', 'echo ROOT_$(id -u)\r')
    await waitFor(() => /ROOT_0/.test(events.data.get('t2') ?? ''))
    core.termClose('t2')
  })

  it('sudoExec with cached password; wrong password re-prompts', async () => {
    const c = core.conn('c1')
    const r = await c.sudoExec('id -u')
    expect(r.stdout.toString().trim()).toBe('0')
    c.setSudoPassword('wrong-one')
    ui.secrets = [PASS]
    ui.asked = []
    const r2 = await c.sudoExec('sudo -k; id -un')
    expect(r2.stdout.toString().trim()).toBe('root')
    // 快取的錯誤密碼失效後，會自動改用登入密碼，不需詢問
    expect(ui.asked).toEqual([])
  })

  it('sudo run streams output', async () => {
    events.sudo = []
    const code = await core.sudoRun('c1', 'r1', 'echo out; echo err >&2; exit 3')
    expect(code).toBe(3)
    expect(events.sudo).toContain('stdout:out\n')
    expect(events.sudo.some((s) => s.startsWith('stderr:err'))).toBe(true)
  })

  it('lists directories, reads/writes text, Big5 fallback', async () => {
    const list = await core.listDir('c1', '/home/ytuser/proj/demo')
    expect(list.map((e) => e.name)).toEqual(['big5.txt', 'readme.txt'])
    const f = await core.readFile('c1', '/home/ytuser/proj/demo/readme.txt')
    expect(f.content).toBe('hello world\n')
    const b = await core.readFile('c1', '/home/ytuser/proj/demo/big5.txt')
    expect(b.encoding).toBe('big5')
    expect(b.content).toBe('中文測試\n')
    await core.writeFile('c1', '/home/ytuser/proj/demo/big5.txt', '中文已修改\n', 'big5')
    const b2 = await core.readFile('c1', '/home/ytuser/proj/demo/big5.txt')
    expect(b2.content).toBe('中文已修改\n')
    await core.writeFile('c1', '/home/ytuser/proj/demo/new.txt', '你好 UTF-8\n', 'utf8')
    expect((await core.readFile('c1', '/home/ytuser/proj/demo/new.txt')).content).toBe('你好 UTF-8\n')
  })

  it('permission denied → EACCES; sudo read/write/list works', async () => {
    await expect(core.readFile('c1', '/root/secret.txt')).rejects.toThrow(/EACCES/)
    await expect(core.writeFile('c1', '/etc/yt-test.conf', 'x=1\n', 'utf8')).rejects.toThrow(/EACCES/)
    const s = await core.readFile('c1', '/root/secret.txt', { sudo: true })
    expect(s.content).toBe('root secret\n')
    await core.writeFile('c1', '/etc/yt-test.conf', 'key=new\n', 'utf8', true)
    expect((await core.readFile('c1', '/etc/yt-test.conf')).content).toBe('key=new\n')
    const st = await core.exec('c1', 'stat -c "%U %a" /etc/yt-test.conf')
    expect(st.stdout.trim()).toBe('root 644')
    const rootList = await core.listDir('c1', '/root', true)
    expect(rootList.find((e) => e.name === 'secret.txt')?.owner).toBe('root')
  })

  it('mkdir / create / rename / chmod / delete (+protected paths)', async () => {
    const base = '/home/ytuser/proj/tmpops'
    await core.mkdir('c1', base)
    await expect(core.mkdir('c1', base)).rejects.toThrow(/EEXIST/)
    await core.createFile('c1', base + '/a.txt')
    await core.rename('c1', base + '/a.txt', base + '/b.txt')
    await core.chmod('c1', base + '/b.txt', 0o600, {})
    const e = await core.stat('c1', base + '/b.txt')
    expect(e.mode).toBe(0o600)
    await core.remove('c1', [base])
    await expect(core.stat('c1', base)).rejects.toThrow(/ENOENT/)
    await expect(core.remove('c1', ['/etc'])).rejects.toThrow(/PROTECTED/)
    await expect(core.remove('c1', ['/home/ytuser'])).rejects.toThrow(/PROTECTED/)
  })

  it('uploads and downloads folders with progress', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-'))
    const src = path.join(tmp, 'upme')
    fs.mkdirSync(path.join(src, 'sub'), { recursive: true })
    fs.writeFileSync(path.join(src, 'a.bin'), Buffer.alloc(300_000, 7))
    fs.writeFileSync(path.join(src, 'sub', 'b.txt'), '中文 b')
    const up = await core.upload('c1', [src], '/home/ytuser/proj')
    expect(up.status).toBe('done')
    expect(up.files).toBe(2)
    expect(up.bytes).toBe(up.total)
    const dl = path.join(tmp, 'dl')
    fs.mkdirSync(dl)
    const down = await core.download('c1', ['/home/ytuser/proj/upme'], dl)
    expect(down.status).toBe('done')
    expect(fs.readFileSync(path.join(dl, 'upme', 'sub', 'b.txt'), 'utf8')).toBe('中文 b')
    expect(fs.statSync(path.join(dl, 'upme', 'a.bin')).size).toBe(300_000)
    // sudo download of root-only file
    const sd = await core.download('c1', ['/root/secret.txt'], dl, true)
    expect(sd.status).toBe('done')
    expect(fs.readFileSync(path.join(dl, 'secret.txt'), 'utf8')).toBe('root secret\n')
    await core.remove('c1', ['/home/ytuser/proj/upme'])
  })

  it('detects agents with interactive PATH, tmux sessions', async () => {
    const env = await core.detectEnv('c1', [
      { id: 'claude', command: 'claude' },
      { id: 'codex', command: 'codex' },
      { id: 'pi', command: 'pi' }
    ])
    expect(env.agents.claude).toBe('/home/ytuser/.local/bin/claude')
    expect(env.agents.codex).toBe('/home/ytuser/fakenvm/bin/codex')
    expect(env.agents.pi).toBeNull()
    expect(env.tmux).toMatch(/tmux$/)
    await core.exec('c1', 'tmux new-session -d -s yt-test-sess')
    const s = await core.tmuxList('c1')
    expect(s.map((x) => x.name)).toContain('yt-test-sess')
    await core.tmuxKill('c1', 'yt-test-sess')
    expect((await core.tmuxList('c1')).map((x) => x.name)).not.toContain('yt-test-sess')
  })

  it('launches agent inside tmux via buildAgentCommand', async () => {
    const cmd = buildAgentCommand({ command: 'claude', args: '--hello', cwd: '/home/ytuser/proj/demo', tmuxSession: 'yt-claude-demo' })
    await core.openTerminal('c1', 't3', { cols: 100, rows: 30, initialCommand: cmd })
    await waitFor(() => /fake claude --hello/.test(events.data.get('t3') ?? ''), 10000)
    const s = await core.tmuxList('c1')
    expect(s.map((x) => x.name)).toContain('yt-claude-demo')
    core.termClose('t3')
    await core.tmuxKill('c1', 'yt-claude-demo')
  })

  it('local port forward reaches remote http server', async () => {
    await core.addForward('c1', { id: 'f1', localPort: 18181, remoteHost: '127.0.0.1', remotePort: 18080 })
    const body = await new Promise<number>((resolve, reject) =>
      http.get('http://127.0.0.1:18181/', (res) => resolve(res.statusCode ?? 0)).on('error', reject)
    )
    expect(body).toBe(200)
    expect(events.forwards[0].status).toBe('listening')
    core.removeForward('c1', 'f1')
    expect(events.forwards.length).toBe(0)
  })

  it('paste upload writes to ~/.cache/yuntechtty/paste', async () => {
    const p = await core.uploadPaste('c1', Buffer.from([137, 80, 78, 71]), 'png')
    expect(p).toMatch(/^\/home\/ytuser\/\.cache\/yuntechtty\/paste\/paste-.*\.png$/)
    const st = await core.stat('c1', p)
    expect(st.size).toBe(4)
  })

  it('reads Claude Code / Codex transcripts incrementally', async () => {
    const cwd = '/home/ytuser/proj/demo'
    const cl = (o: unknown): string => JSON.stringify(o).replace(/'/g, "'\\''")
    const l1 = cl({ type: 'user', cwd, message: { role: 'user', content: 'Explain the repo' } })
    const l2 = cl({ type: 'assistant', cwd, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'This repo is a demo.' }] } })
    await core.exec('c1', `rm -rf ~/.claude/projects ~/.codex/sessions; d=~/.claude/projects/-home-ytuser-proj-demo; mkdir -p $d; printf '%s\\n%s\\n' '${l1}' '${l2}' > $d/s1.jsonl`)
    const r1 = await core.readTranscript('c1', { agentId: 'claude', cwd })
    expect(r1.messages.map((m) => m.text)).toEqual(['Explain the repo', 'This repo is a demo.'])
    expect(r1.file).toMatch(/s1\.jsonl$/)
    // 沒有新內容
    const r2 = await core.readTranscript('c1', { agentId: 'claude', cwd, cursor: r1.cursor })
    expect(r2.messages).toEqual([])
    expect(r2.fresh).toBe(false)
    // 追加一則回覆
    const l3 = cl({ type: 'assistant', cwd, message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'Next I will add tests.' }] } })
    await core.exec('c1', `printf '%s\\n' '${l3}' >> ~/.claude/projects/-home-ytuser-proj-demo/s1.jsonl`)
    const r3 = await core.readTranscript('c1', { agentId: 'claude', cwd, cursor: r2.cursor })
    expect(r3.messages.map((m) => m.text)).toEqual(['Next I will add tests.'])

    // Codex：以 session_meta 中的 cwd 找出對應的紀錄檔
    const meta = (dir: string): string => cl({ type: 'session_meta', payload: { cwd: dir } })
    const reply = (t: string): string => cl({ type: 'event_msg', payload: { type: 'agent_message', message: t } })
    await core.exec(
      'c1',
      `d=~/.codex/sessions/2026/12/02; mkdir -p $d; printf '%s\\n%s\\n' '${meta(cwd)}' '${reply('codex for demo')}' > $d/rollout-a.jsonl; sleep 1; printf '%s\\n%s\\n' '${meta('/tmp')}' '${reply('codex for tmp')}' > $d/rollout-b.jsonl`
    )
    const c1 = await core.readTranscript('c1', { agentId: 'codex', cwd })
    expect(c1.messages.map((m) => m.text)).toEqual(['codex for demo'])
    const c2 = await core.readTranscript('c1', { agentId: 'codex', cwd: '/tmp' })
    expect(c2.messages.map((m) => m.text)).toEqual(['codex for tmp'])
    // 已知工作目錄但沒有對應紀錄：不可誤讀其他專案（包含路徑前綴相同的專案）
    expect((await core.readTranscript('c1', { agentId: 'codex', cwd: '/nowhere' })).file).toBeNull()
    expect((await core.readTranscript('c1', { agentId: 'claude', cwd: '/home/ytuser/proj' })).file).toBeNull()
  })

  it('captures tmux pane text and its cwd', async () => {
    await core.exec('c1', "tmux new-session -d -s yt-cap -c /home/ytuser/proj; tmux send-keys -t yt-cap 'echo CAPTURE-ME' Enter; sleep 0.5")
    const text = await core.tmuxCapture('c1', 'yt-cap', 100)
    expect(text).toContain('CAPTURE-ME')
    const r = await core.readTranscript('c1', { agentId: 'claude', tmuxSession: 'yt-cap' })
    expect(r.cwd).toBe('/home/ytuser/proj')
    await core.tmuxKill('c1', 'yt-cap')
  })

  it('runs remote AI CLI (claude -p) with stdin and interactive PATH', async () => {
    const chunks: string[] = []
    const out = await core.runRemoteAi('c1', 'claude -p', '請翻譯', 'Hello 世界', (s) => chunks.push(s))
    expect(out).toBe('FAKE-CLAUDE-P:Hello 世界')
    expect(chunks.join('')).toContain('FAKE-CLAUDE-P')
    await expect(core.runRemoteAi('c1', 'no-such-ai -p', 'x', 'y', () => undefined)).rejects.toThrow(/AI_REMOTE/)
  })

  it('looks up remote docs: --help fallback on minimized systems, builtins, pydoc', async () => {
    const ls = await core.commandHelp('c1', 'ls', 'linux')
    expect(['man', 'help']).toContain(ls.source)
    expect(ls.text).toMatch(/--all|list directory/i)
    const cd = await core.commandHelp('c1', 'cd', 'linux')
    expect(cd.source).toBe('builtin')
    const py = await core.commandHelp('c1', 'json.dumps', 'python')
    expect(py.source).toBe('pydoc')
    expect(py.text).toMatch(/dumps/)
    await expect(core.commandHelp('c1', 'no-such-cmd-xyz', 'linux')).rejects.toThrow(/ENOENT/)
    await expect(core.commandHelp('c1', 'nosuchmodule_xyz', 'python')).rejects.toThrow(/ENOENT/)
    await expect(core.commandHelp('c1', 'ls; reboot', 'linux')).rejects.toThrow(/INVALID/)
    const ctx = await core.commandContext('c1')
    expect(ctx).toMatch(/作業系統：/)
    expect(ctx).toMatch(/Python：Python 3/)
    expect(ctx).toMatch(/可用工具：.*tmux/)
  })

  it('terminal gets disconnected exit when connection closes', async () => {
    await core.openTerminal('c1', 't9', { cols: 80, rows: 24 })
    core.closeConnection('c1')
    await waitFor(() => events.exits.get('t9')?.reason === 'disconnected')
  })
})
