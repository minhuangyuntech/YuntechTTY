import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as net from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import { Duplex, PassThrough } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  X11Forwarder,
  buildSetup,
  defaultDisplay,
  failedReply,
  findAuth,
  findLocalXServer,
  parseDisplay,
  parseSetup,
  parseXauthority,
  probeXServer,
  rewriteSetup
} from '../src/main/core/x11'
import { NO_DISPLAY_RE } from '../src/main/core/terminal'

/** 組出 Xauthority 檔案內容 */
function xauthEntry(family: number, address: Buffer, number: string, name: string, data: Buffer): Buffer {
  const f = (b: Buffer): Buffer => Buffer.concat([Buffer.from([b.length >> 8, b.length & 0xff]), b])
  return Buffer.concat([Buffer.from([family >> 8, family & 0xff]), f(address), f(Buffer.from(number)), f(Buffer.from(name)), f(data)])
}

describe('X11 display parsing', () => {
  it('parses common DISPLAY forms', () => {
    expect(parseDisplay(':0', 'linux')).toMatchObject({ kind: 'unix', paths: ['/tmp/.X11-unix/X0', '\0/tmp/.X11-unix/X0'], number: 0, screen: 0 })
    expect(parseDisplay(':1.2', 'darwin')).toMatchObject({ kind: 'unix', paths: ['/tmp/.X11-unix/X1'], number: 1, screen: 2 })
    expect(parseDisplay('unix:3', 'linux')).toMatchObject({ kind: 'unix', number: 3 })
    expect(parseDisplay('localhost:10.0', 'linux')).toMatchObject({ kind: 'tcp', host: '127.0.0.1', port: 6010, number: 10 })
    expect(parseDisplay(':0', 'win32')).toMatchObject({ kind: 'tcp', host: '127.0.0.1', port: 6000 })
    expect(parseDisplay('localhost:0.0', 'win32')).toMatchObject({ kind: 'tcp', host: '127.0.0.1', port: 6000 })
    expect(parseDisplay('192.168.1.5:1', 'win32')).toMatchObject({ kind: 'tcp', host: '192.168.1.5', port: 6001 })
    expect(parseDisplay('[::1]:0', 'linux')).toMatchObject({ kind: 'tcp', host: '::1', port: 6000 })
    const q = parseDisplay('/private/tmp/com.apple.launchd.abc/org.xquartz:0', 'darwin')
    expect(q).toMatchObject({ kind: 'unix', number: 0, paths: ['/private/tmp/com.apple.launchd.abc/org.xquartz:0'] })
    expect(() => parseDisplay('nonsense', 'linux')).toThrow(/X11_DISPLAY/)
    expect(defaultDisplay({ platform: 'win32', env: {} })).toBe('localhost:0.0')
    expect(defaultDisplay({ platform: 'linux', env: { DISPLAY: ':1' } })).toBe(':1')
  })

  it('recognises "cannot open display" messages from common toolkits', () => {
    for (const m of [
      'Error: Can\'t open display: ',
      '(gedit:4242): Gtk-WARNING **: 10:00:00.000: cannot open display: ',
      'qt.qpa.xcb: could not connect to display ',
      'Error: no DISPLAY environment variable specified',
      '_tkinter.TclError: no display name and no $DISPLAY environment variable',
      'Unable to open display'
    ])
      expect(NO_DISPLAY_RE.test(m)).toBe(true)
    expect(NO_DISPLAY_RE.test('export DISPLAY=:0')).toBe(false)
  })

  it('finds local X servers to auto-start', () => {
    const exists = (p: string): boolean => p.includes('VcXsrv')
    const s = findLocalXServer({ platform: 'win32', env: { ProgramFiles: 'C:\\Program Files' }, exists })
    expect(s?.name).toBe('VcXsrv')
    expect(s?.args(0)).toEqual([':0', '-multiwindow', '-clipboard', '-wgl'])
    expect(findLocalXServer({ platform: 'darwin', env: {}, exists: (p) => p === '/Applications/Utilities/XQuartz.app' })).toMatchObject({ name: 'XQuartz', command: 'open' })
    expect(findLocalXServer({ platform: 'linux', env: {}, exists: () => true })).toBeNull()
  })
})

describe('Xauthority', () => {
  it('parses entries and picks the matching cookie', () => {
    const local = randomBytes(16)
    const wild = randomBytes(16)
    const other = randomBytes(16)
    const buf = Buffer.concat([
      xauthEntry(256, Buffer.from('otherhost'), '0', 'MIT-MAGIC-COOKIE-1', other),
      xauthEntry(65535, Buffer.alloc(0), '0', 'MIT-MAGIC-COOKIE-1', wild),
      xauthEntry(256, Buffer.from('myhost'), '0', 'MIT-MAGIC-COOKIE-1', local),
      xauthEntry(256, Buffer.from('myhost'), '1', 'MIT-MAGIC-COOKIE-1', other),
      xauthEntry(0, Buffer.from([10, 0, 0, 5]), '2', 'MIT-MAGIC-COOKIE-1', other),
      Buffer.from([1, 0, 0]) // 結尾不完整
    ])
    const entries = parseXauthority(buf)
    expect(entries).toHaveLength(5)
    expect(findAuth(entries, parseDisplay(':0', 'linux'), 'myhost')?.data).toEqual(local)
    expect(findAuth(entries, parseDisplay('localhost:0', 'linux'), 'myhost.example.edu')?.data).toEqual(local)
    expect(findAuth(entries, parseDisplay(':0', 'linux'), 'nomatch')?.data).toEqual(wild)
    expect(findAuth(entries, parseDisplay('10.0.0.5:2', 'linux'), 'myhost')?.data).toEqual(other)
    expect(findAuth(entries, parseDisplay(':7', 'linux'), 'myhost')).toBeNull()
  })
})

describe('X11 setup rewriting', () => {
  const fake = randomBytes(16)
  const real = { name: 'MIT-MAGIC-COOKIE-1', data: randomBytes(16) }

  for (const le of [true, false]) {
    it(`replaces the fake cookie (${le ? 'little' : 'big'} endian) and keeps trailing data`, () => {
      const setup = buildSetup(le, 11, 0, { name: 'MIT-MAGIC-COOKIE-1', data: fake })
      const trailing = Buffer.from('first-request')
      const all = Buffer.concat([setup, trailing])
      // 分段送達也要能處理
      expect(rewriteSetup(all.subarray(0, 5), fake, real).status).toBe('need')
      expect(rewriteSetup(all.subarray(0, setup.length - 1), fake, real).status).toBe('need')
      const r = rewriteSetup(all, fake, real)
      if (r.status !== 'ok') throw new Error('expected ok')
      const p = parseSetup(r.out)
      if (p.status !== 'ok') throw new Error('expected parse ok')
      expect(p).toMatchObject({ le, major: 11, minor: 0, authName: 'MIT-MAGIC-COOKIE-1' })
      expect(p.authData).toEqual(real.data)
      expect(r.out.subarray(p.length)).toEqual(trailing)
      // 本機沒有 cookie：送出不帶驗證的 setup
      const n = rewriteSetup(all, fake, null)
      if (n.status !== 'ok') throw new Error('expected ok')
      expect(parseSetup(n.out)).toMatchObject({ status: 'ok', authName: '' })
    })
  }

  it('rejects wrong or missing cookies', () => {
    const wrong = rewriteSetup(buildSetup(true, 11, 0, { name: 'MIT-MAGIC-COOKIE-1', data: randomBytes(16) }), fake, real)
    expect(wrong).toMatchObject({ status: 'reject', le: true })
    expect(rewriteSetup(buildSetup(false, 11, 0, null), fake, real)).toMatchObject({ status: 'reject', le: false })
    expect(rewriteSetup(Buffer.from('GET / HTTP/1.1\r\n'), fake, real)).toMatchObject({ status: 'reject' })
    const f = failedReply(true, 'nope')
    expect(f[0]).toBe(0)
    expect(f[1]).toBe(4)
    expect(f.readUInt16LE(2)).toBe(11)
    expect(f.toString('latin1', 8, 12)).toBe('nope')
    expect(f.length % 4).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// 以真正的 Xvfb 測試握手、cookie 替換與轉送
// ---------------------------------------------------------------------------
const hasXvfb = spawnSync('sh', ['-c', 'command -v Xvfb && command -v xauth'], { encoding: 'utf8' }).status === 0

describe.skipIf(!hasXvfb)('X11 with Xvfb', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-x11-'))
  const authFile = path.join(dir, 'Xauthority')
  const cookie = randomBytes(16).toString('hex')
  const num = 70 + Math.floor(Math.random() * 20)
  let xvfb: ChildProcess

  beforeAll(async () => {
    spawnSync('xauth', ['-f', authFile, 'add', `:${num}`, '.', cookie])
    xvfb = spawn('Xvfb', [`:${num}`, '-auth', authFile, '-screen', '0', '800x600x24', '-listen', 'tcp', '-nolisten', 'unix'], { stdio: 'ignore' })
    // 等待 TCP 6000+num
    for (let i = 0; i < 50; i++) {
      const ok = await new Promise<boolean>((r) => {
        const s = net.connect(6000 + num, '127.0.0.1', () => (s.destroy(), r(true)))
        s.on('error', () => r(false))
      })
      if (ok) return
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('Xvfb did not start')
  })
  afterAll(() => {
    xvfb?.kill()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('probes the X server with and without the right cookie', async () => {
    const cfg = { display: `localhost:${num}`, xauthority: authFile }
    const ok = await probeXServer(cfg, { hostname: os.hostname() })
    expect(ok).toMatchObject({ ok: true, width: 800, height: 600, usedCookie: true })
    expect(ok.vendor).toMatch(/X\.Org/)
    const denied = await probeXServer({ display: `localhost:${num}`, xauthority: path.join(dir, 'missing') })
    expect(denied.ok).toBe(false)
    expect(denied.message).toMatch(/拒絕連線/)
    const down = await probeXServer({ display: 'localhost:99' })
    expect(down.ok).toBe(false)
    expect(down.message).toMatch(/沒有在執行/)
  })

  it('forwards a channel after swapping the cookie, and rejects strangers', async () => {
    const fw = new X11Forwarder(() => ({ display: `localhost:${num}`, xauthority: authFile, autoStart: false }), { hostname: os.hostname() })
    const open = (): { remote: PassThrough; fromLocal: Promise<Buffer> } => {
      // 模擬 ssh2 的 channel：remote 寫入＝遠端程式送來的資料；ch 寫出＝送回遠端
      const toLocal = new PassThrough()
      const toRemote = new PassThrough()
      const ch = Object.assign(new Duplex({
        read() {},
        write(chunk: Buffer, _e: string, cb: () => void) {
          toRemote.write(chunk)
          cb()
        },
        final(cb: () => void) {
          toRemote.end()
          cb()
        }
      }), { close() { ch.destroy(); ch.emit('close') } })
      toLocal.on('data', (d) => ch.push(d))
      fw.handle(() => ch)
      const fromLocal = new Promise<Buffer>((resolve) => {
        let b = Buffer.alloc(0)
        toRemote.on('data', (d: Buffer) => {
          b = Buffer.concat([b, d])
          if (b.length >= 8 && b.length >= 8 + b.readUInt16LE(6) * 4) resolve(b)
        })
      })
      return { remote: toLocal, fromLocal }
    }
    const good = open()
    good.remote.write(buildSetup(true, 11, 0, { name: 'MIT-MAGIC-COOKIE-1', data: fw.cookie }))
    const reply = await good.fromLocal
    expect(reply[0]).toBe(1) // 成功：Xvfb 接受了換過的 cookie
    expect(fw.status().active).toBe(1)

    const bad = open()
    bad.remote.write(buildSetup(true, 11, 0, { name: 'MIT-MAGIC-COOKIE-1', data: randomBytes(16) }))
    const r2 = await bad.fromLocal
    expect(r2[0]).toBe(0)
    expect(r2.toString('latin1', 8, 8 + r2[1])).toMatch(/wrong authentication/)
    expect(fw.status().rejected).toBe(1)
    expect(fw.status().lastError).toMatch(/cookie 不符/)
  })
})
