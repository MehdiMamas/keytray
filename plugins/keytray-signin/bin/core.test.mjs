import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cliArgvFor, helperCommand, helperPath, helperSend, hostPlatform, isWsl, routeFor, run, socketPathFor } from './core.mjs'

const SECRETS = ['482913', 'https://github.com/login/magic?t=SECRETLINK', 'tok_SECRET_TOKEN']

// Mock agent: answers like the real agent and leaks secret-named keys that must never surface.
function mock(reply) {
  const seen = []
  const send = async req => {
    seen.push(req)
    return { code: SECRETS[0], otp: SECRETS[0], link: SECRETS[1], url: SECRETS[1], token: SECRETS[2], ...reply(req) }
  }
  return { seen, send }
}
const down = () => Promise.reject(new Error('unreachable'))
const fsOf = files => ({
  exists: p => files.includes(p),
  list: d => [...new Set(files.filter(f => f.startsWith(`${d}/`)).map(f => f.slice(d.length + 1).split('/')[0]))].map(name => ({ name })),
})

test('ok: status, pending, fill_code with wait, open_link', async () => {
  const m = mock(r =>
    r.command === 'status' ? { ok: true, enabled: true, allowlist: ['github.com'], rateLeft: 9 }
    : r.command === 'pending' ? { ok: true, hasField: true, codeAvailable: { sender: 'GitHub', ageSeconds: 5 }, linkAvailable: null }
    : r.command === 'fill_code' ? { ok: true, filled: true, sender: 'GitHub', ageSeconds: 7 }
    : { ok: true, opened: true, sender: 'Vercel', ageSeconds: 3 })
  assert.match(await run('status', {}, m.send), /requests left=9; allowed sites: github\.com/)
  assert.match(await run('pending', { tabId: 7 }, m.send), /code available \(from "GitHub", 5 s old\)/)
  assert.match(await run('fill_code', { tabId: 7, wait: 500 }, m.send), /^ok: filled the emailed code/)
  assert.deepEqual(m.seen[2], { command: 'fill_code', args: [7, 120] })
  assert.match(await run('open_link', { tabId: 2 }, m.send), /^ok: opened/)
  assert.deepEqual(m.seen[1], { command: 'pending', args: [7] })
})

test('no own site list: any site reaches Keytray, its refusal text is passed through', async () => {
  const ok = mock(() => ({ ok: true, filled: true, sender: 'Example', ageSeconds: 1 }))
  assert.match(await run('fill_code', { site: 'example.org', tabId: 1 }, ok.send), /^ok:/)
  assert.equal(ok.seen.length, 1)
  for (const e of ['site is not allowlisted', 'link site is not allowlisted']) {
    const out = await run('fill_code', { tabId: 1 }, mock(() => ({ ok: false, error: e })).send)
    assert.match(out, /^not_allowed: Keytray says "/)
    assert.ok(out.includes(e))
    assert.match(out, /Keytray Options/)
  }
  assert.match(await run('status', {}, mock(() => ({ ok: true, enabled: true, allowlist: ['*'] })).send), /allowed sites: all https sites/)
  assert.match(await run('fill_code', { tabId: 1 }, mock(() => ({ ok: false, error: 'something new' })).send), /^error: Keytray says "something new"/)
})

test('nothing pending, wait timeout, bad tab id', async () => {
  const m = mock(r => (r.command === 'pending' ? { ok: true, hasField: false, codeAvailable: null, linkAvailable: null } : { ok: false, error: r.command === 'fill_code' ? 'no fresh code' : 'no fresh sign-in link' }))
  assert.match(await run('pending', { tabId: 1 }, m.send), /^nothing_pending/)
  assert.match(await run('fill_code', { tabId: 1 }, m.send), /^no_code/)
  assert.match(await run('open_link', { tabId: 1 }, m.send), /^no_link/)
  const t = mock(() => ({ ok: false, error: 'timed out waiting for a code' }))
  assert.match(await run('fill_code', { tabId: 1, wait: 30 }, t.send), /^timeout/)
  assert.deepEqual(t.seen[0].args, [1, 30])
  assert.match(await run('fill_code', { tabId: '1 & calc' }, t.send), /^error: tabId/)
})

test('unreachable: no agent, extension gone, helper says host not running', async () => {
  assert.match(await run('status', {}, down), /^unreachable/)
  assert.match(await run('fill_code', { tabId: 1 }, mock(() => ({ ok: false, error: 'no reply from the extension' })).send), /^unreachable/)
  const msg = 'Keytray host is not running. Install it with native/install.sh (Windows: native\\windows\\install.ps1) and enable Agent sign-in in Options.'
  assert.match(await run('status', {}, mock(() => ({ ok: false, error: msg })).send), /^unreachable: Keytray says "Keytray host is not running/)
})

test('no result ever contains a secret value', async () => {
  const out = []
  const good = mock(() => ({ ok: true, enabled: true, hasField: true, filled: true, opened: true, sender: 'GitHub', ageSeconds: 1, allowlist: ['github.com'], codeAvailable: { sender: 'GitHub', ageSeconds: 1, code: SECRETS[0] }, linkAvailable: { sender: 'GitHub', ageSeconds: 1, link: SECRETS[1] }, extra: SECRETS }))
  for (const op of ['status', 'pending', 'fill_code', 'open_link']) out.push(await run(op, { tabId: 1 }, good.send))
  for (const e of ['no fresh code', 'rate limit reached', 'link site is not allowlisted', 'weird']) {
    out.push(await run('fill_code', { tabId: 1 }, mock(() => ({ ok: false, error: e, message: SECRETS.join(' ') })).send))
  }
  for (const s of SECRETS) for (const o of out) assert.ok(!o.includes(s), o)
})

test('helper argv: op name and integers only', () => {
  assert.deepEqual(cliArgvFor({ command: 'status', args: [] }), ['status'])
  assert.deepEqual(cliArgvFor({ command: 'pending', args: [4] }), ['pending', '4'])
  assert.deepEqual(cliArgvFor({ command: 'fill_code', args: [4, 120] }), ['fill_code', '4', '--wait', '120'])
  assert.deepEqual(cliArgvFor({ command: 'fill_code', args: [4] }), ['fill_code', '4'])
  assert.deepEqual(cliArgvFor({ command: 'open_link', args: [4] }), ['open_link', '4'])
})

const WIN = { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }
const WIN_HELPER = 'C:/Users/me/AppData/Local/Keytray/keytray.cmd'
const MNT_HELPER = '/mnt/c/Users/me/AppData/Local/Keytray/keytray.cmd'

test('win32: the helper is the route, no helper -> no route (no tools)', async () => {
  assert.deepEqual(await routeFor({ env: WIN, platform: 'win32', wsl: false, home: 'C:/Users/me', ...fsOf([WIN_HELPER]) }), { kind: 'helper', path: WIN_HELPER })
  assert.equal(await routeFor({ env: WIN, platform: 'win32', wsl: false, home: 'C:/Users/me', ...fsOf([]) }), null)
  assert.equal(await helperPath({ env: { KEYTRAY_APPDIR: 'D:\\kt' }, platform: 'win32', ...fsOf(['D:/kt/keytray.cmd']) }), 'D:/kt/keytray.cmd')
})

test('win32: status runs cmd.exe /d /c <helper> status and reads its JSON (non-zero exit still counts)', async () => {
  const calls = []
  const runner = async (cmd, args, init) => {
    calls.push({ cmd, args, init })
    return { stdout: '{"ok": false, "error": "Keytray host is not running. Install it."}\r\n', code: 2 }
  }
  const out = await run('status', {}, helperSend(WIN_HELPER, 'win32', runner))
  assert.match(out, /^unreachable: Keytray says "Keytray host is not running/)
  assert.deepEqual(calls[0].cmd, 'cmd.exe')
  assert.deepEqual(calls[0].args, ['/d', '/c', 'C:\\Users\\me\\AppData\\Local\\Keytray\\keytray.cmd', 'status'])
  assert.equal(calls[0].init.cwd, undefined)
  const ok = async (cmd, args, init) => { calls.push({ cmd, args, init }); return { stdout: '{"ok": true, "filled": true, "sender": "GitHub", "ageSeconds": 3}\n', code: 0 } }
  assert.match(await run('fill_code', { tabId: 9, wait: 60 }, helperSend(WIN_HELPER, 'win32', ok)), /^ok: filled/)
  assert.deepEqual(calls[1].args.slice(3), ['fill_code', '9', '--wait', '60'])
  assert.ok(calls[1].init.waitMs > 120000)
  assert.match(await run('status', {}, helperSend(WIN_HELPER, 'win32', async () => ({ stdout: '', code: 9009 }))), /^unreachable/)
})

test('win32: a helper path with a space stays one argument', () => {
  const c = helperCommand('C:/Users/Jo Ann/AppData/Local/Keytray/keytray.cmd', 'win32', ['status'])
  assert.deepEqual(c.args, ['/d', '/c', 'C:\\Users\\Jo Ann\\AppData\\Local\\Keytray\\keytray.cmd', 'status'])
})

test('WSL: socket when it exists, else the Windows helper through cmd.exe from /mnt/c', async () => {
  const home = '/home/me'
  const sock = '/home/me/.local/share/Keytray/agent.sock'
  assert.deepEqual(await routeFor({ env: {}, platform: 'linux', wsl: true, home, ...fsOf([sock, MNT_HELPER]) }), { kind: 'socket', path: sock })
  assert.deepEqual(await routeFor({ env: {}, platform: 'linux', wsl: true, home, ...fsOf([MNT_HELPER, '/mnt/c/Users/Public/x']) }), { kind: 'helper', path: MNT_HELPER })
  assert.equal(await routeFor({ env: {}, platform: 'linux', wsl: true, home, ...fsOf([]) }), null)
  const calls = []
  const runner = async (cmd, args, init) => { calls.push({ cmd, args, init }); return { stdout: '{"ok": true, "enabled": true, "rateLeft": 10, "allowlist": ["github.com"]}\n' } }
  assert.match(await run('status', {}, helperSend(MNT_HELPER, 'linux', runner)), /^ok: agent reachable/)
  assert.deepEqual(calls[0], { cmd: 'cmd.exe', args: ['/d', '/c', 'C:\\Users\\me\\AppData\\Local\\Keytray\\keytray.cmd', 'status'], init: { cwd: '/mnt/c', waitMs: 30000 } })
  assert.equal(await isWsl(async () => '5.15.153.1-microsoft-standard-WSL2'), true)
  assert.equal(await isWsl(async () => '6.8.0-generic'), false)
})

test('macOS and Linux: the socket only, as before; never the helper', async () => {
  assert.equal(socketPathFor({ KEYTRAY_AGENT_SOCK: '/x/k.sock' }, 'darwin', '/h'), '/x/k.sock')
  assert.equal(socketPathFor({}, 'darwin', '/h'), '/h/Library/Application Support/Keytray/agent.sock')
  assert.equal(socketPathFor({}, 'linux', '/h'), '/h/.local/share/Keytray/agent.sock')
  assert.equal(socketPathFor({ XDG_DATA_HOME: '/d' }, 'linux', '/h'), '/d/Keytray/agent.sock')
  const mac = '/h/Library/Application Support/Keytray/agent.sock'
  assert.deepEqual(await routeFor({ env: {}, platform: 'darwin', wsl: false, home: '/h', ...fsOf([mac]) }), { kind: 'socket', path: mac })
  assert.equal(await routeFor({ env: {}, platform: 'darwin', wsl: false, home: '/h', ...fsOf([]) }), null)
  assert.equal(await routeFor({ env: {}, platform: 'linux', wsl: false, home: '/h', ...fsOf([MNT_HELPER]) }), null)
  assert.equal(await routeFor({ env: {}, platform: 'linux', wsl: false, home: '/h', exists: () => Promise.reject(new Error('x')), list: () => [] }), null)
})

test('hostPlatform: from the environment, since modules get no process', async () => {
  assert.equal(await hostPlatform(async n => (n === 'OS' ? 'Windows_NT' : undefined), () => false), 'win32')
  assert.equal(await hostPlatform(async () => undefined, p => p === '/System/Library/CoreServices'), 'darwin')
  assert.equal(await hostPlatform(async () => undefined, () => false), 'linux')
})
