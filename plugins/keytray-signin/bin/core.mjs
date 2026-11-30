// Pure logic (no Node imports, so the hook and tests can load it). Every result is built from whitelisted reply fields only:
// code, link, url, token and any other key are never read. Which sites Keytray acts on is the extension's own setting
// (Options: the site list, or "Allow all sites"); this mod keeps no list and passes Keytray's refusal through.
export const MAX_WAIT = 120

const str = (v, n = 80) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '')
const names = v => (Array.isArray(v) ? v.map(x => str(x)).filter(Boolean) : [])
const age = v => (Number.isFinite(v) ? Math.max(0, Math.round(v)) : null)
const mail = m => (m && typeof m === 'object' ? `from "${str(m.sender)}", ${age(m.ageSeconds) ?? '?'} s old` : null)
const sites = v => {
  const l = names(v)
  if (l.includes('*')) return 'all https sites'

  return l.join(', ') || 'as set in Keytray Options'
}

const NEEDS_USER = {
  'no code field filled on this tab': 'a code exists but no code field took it. Check the tab shows the code step, then retry.',
  'rate limit reached': 'Keytray allows 10 requests in 10 minutes. Wait, or ask the user.',
  'agent sign-in is off': 'agent sign-in is switched off in Keytray Options. Ask the user to turn it on.',
  'tab not found': 'that tab id does not exist. Check the tab id.',
}
const NOTHING = {
  'no fresh code': 'no_code: no unused emailed code from the last 10 minutes. Trigger the email on the site, then call again with wait.',
  'timed out waiting for a code': 'timeout: no code arrived in time. Check the site really sent one, then retry.',
  'no fresh sign-in link': 'no_link: no unused emailed sign-in link from the last 10 minutes. Trigger the email on the site, then retry.',
}
// Errors the helper CLI itself prints when it cannot reach the extension (keytray native/keytray-agent-cli.py).
const UNREACHABLE = /^(keytray host is not running|keytray helper is not installed|could not reach keytray|empty reply from keytray|bad reply from keytray)/i

export function describe(op, r) {
  if (!r || typeof r !== 'object') return 'unreachable: the Keytray agent gave an unreadable answer.'
  if (r.ok === true) {
    if (op === 'status') return `ok: agent reachable; sign-in enabled=${r.enabled === true}; requests left=${age(r.rateLeft) ?? '?'}; allowed sites: ${sites(r.allowlist)}.`
    if (op === 'pending') {
      const c = mail(r.codeAvailable)
      const l = mail(r.linkAvailable)
      if (!c && !l) return `nothing_pending: no fresh emailed code or link. Code field on tab=${r.hasField === true}.`

      return `ok: code field on tab=${r.hasField === true}; code ${c ? `available (${c})` : 'none'}; link ${l ? `available (${l})` : 'none'}.`
    }
    if (op === 'fill_code') return `ok: filled the emailed code (${mail(r) ?? 'mail'}). Nothing was submitted: click the page's own submit button.`

    return `ok: opened the emailed sign-in link in the tab (${mail(r) ?? 'mail'}).`
  }
  const e = str(r.error, 200)
  if (/not allowlisted/i.test(e)) return `not_allowed: Keytray says "${e}". Which sites it acts on is set in Keytray Options (the site list, or Allow all sites). Ask the user to sign in themselves or to allow the site there.`
  if (NOTHING[e]) return NOTHING[e]
  if (NEEDS_USER[e]) return `needs_user: ${NEEDS_USER[e]}`
  if (e === 'no reply from the extension') return 'unreachable: the Keytray extension gave no answer (reloaded or asleep).'
  if (UNREACHABLE.test(e)) return `unreachable: Keytray says "${e}"`

  return e ? `error: Keytray says "${e}"` : 'error: the Keytray agent refused the request.'
}

// op: status | pending | fill_code | open_link. args: { tabId, wait }. send(req) -> the agent's reply object.
export async function run(op, args = {}, send) {
  let req
  if (op === 'status') req = { command: 'status', args: [] }
  else if (['pending', 'fill_code', 'open_link'].includes(op)) {
    const tabId = Number(args.tabId)
    if (!Number.isInteger(tabId) || tabId < 0) return 'error: tabId must be the number of the Chrome tab.'
    req = { command: op, args: [tabId] }
    const w = Number(args.wait)
    if (op === 'fill_code' && Number.isFinite(w) && w > 0) req.args.push(Math.min(MAX_WAIT, Math.round(w)))
  } else return 'error: unknown operation.'
  try {
    return describe(op, await send(req))
  } catch {
    return 'unreachable: the Keytray agent is not running (browser closed, Agent sign-in off in Options, or helper not installed).'
  }
}

// The helper CLI's argv for a request (keytray-agent-cli.py: status | pending <tab> | fill_code <tab> [--wait N] | open_link <tab>).
// Only the op name and integers ever reach it, so nothing a page or a model wrote is parsed by cmd.exe.
export function cliArgvFor(req) {
  const [tab, wait] = req.args ?? []
  if (req.command === 'status') return ['status']
  const argv = [req.command, String(tab)]
  if (req.command === 'fill_code' && wait !== undefined) argv.push('--wait', String(wait))

  return argv
}

// Where the Keytray agent listens on macOS and Linux (and WSL when a Linux helper runs there). Pure (no node:path).
export function socketPathFor(env, platform, home) {
  if (env.KEYTRAY_AGENT_SOCK) return env.KEYTRAY_AGENT_SOCK
  if (platform === 'darwin') return `${home}/Library/Application Support/Keytray/agent.sock`

  return `${env.XDG_DATA_HOME || `${home}/.local/share`}/Keytray/agent.sock`
}

export async function isWsl(read) {
  try {
    return /microsoft/i.test(String(await read('/proc/sys/kernel/osrelease')))
  } catch {
    return false
  }
}

export const HELPER = 'keytray.cmd'
const SKIP_USERS = new Set(['public', 'default', 'all users'])
const slashes = p => String(p).replace(/\\/g, '/').replace(/\/+$/, '')
// "/mnt/c/Users/me/x" <-> "C:\Users\me\x"
export const winToMnt = p => slashes(p).replace(/^([A-Za-z]):(\/|$)/, (_, d, sl) => `/mnt/${d.toLowerCase()}${sl}`)
export const mntToWin = p => String(p).replace(/^\/mnt\/([a-z])(\/|$)/, (_, d) => `${d.toUpperCase()}:\\`).replace(/\//g, '\\')

// The Windows helper %LOCALAPPDATA%\Keytray\keytray.cmd, or null. env: { KEYTRAY_APPDIR, LOCALAPPDATA }; exists(path), list(path) -> [{ name }].
// win32: KEYTRAY_APPDIR or %LOCALAPPDATA%\Keytray. WSL: the first /mnt/c/Users/<name>/AppData/Local/Keytray (by name) that holds it.
export async function helperPath({ env, platform, wsl, exists, list }) {
  const has = async dir => {
    const f = `${dir}/${HELPER}`
    try {
      return (await exists(f)) ? f : null
    } catch {
      return null
    }
  }
  if (platform === 'win32') {
    const dir = env.KEYTRAY_APPDIR || (env.LOCALAPPDATA && `${env.LOCALAPPDATA}/Keytray`)
    return dir ? has(slashes(dir)) : null
  }
  if (!(platform === 'linux' && wsl)) return null
  if (env.KEYTRAY_APPDIR) return has(winToMnt(env.KEYTRAY_APPDIR))
  let users = []
  try {
    users = await list('/mnt/c/Users')
  } catch {
    return null
  }
  const dirs = users.map(u => String(u?.name ?? '')).filter(n => n && !SKIP_USERS.has(n.toLowerCase())).sort()
  for (const n of dirs) {
    const f = await has(`/mnt/c/Users/${n}/AppData/Local/Keytray`)
    if (f) return f
  }

  return null
}

// How to reach the agent: { kind: 'helper', path } or { kind: 'socket', path } or null.
// win32: the helper only. WSL: the socket when one exists, else the Windows helper through cmd.exe. macOS/Linux: the socket.
export async function routeFor({ env, platform, wsl, home, exists, list }) {
  if (platform === 'win32') {
    const h = await helperPath({ env, platform, wsl: false, exists, list })
    return h ? { kind: 'helper', path: h } : null
  }
  const sock = socketPathFor(env, platform, home)
  const sockThere = await Promise.resolve(exists(sock)).catch(() => false)
  if (sockThere) return { kind: 'socket', path: sock }
  if (platform === 'linux' && wsl) {
    const h = await helperPath({ env, platform, wsl, exists, list })
    if (h) return { kind: 'helper', path: h }
  }

  return null
}

// The process that runs the helper: cmd.exe /d /c <keytray.cmd> <argv>, no shell around it. From WSL the path is the Windows one and cwd /mnt/c.
export function helperCommand(path, platform, argv) {
  const win = platform === 'win32' ? String(path).replace(/\//g, '\\') : mntToWin(path)

  return { cmd: 'cmd.exe', args: ['/d', '/c', win, ...argv], cwd: platform === 'win32' ? undefined : '/mnt/c' }
}

// The last line of the output that parses as a JSON object, or null.
export function lastJson(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].trim()
    if (!l.startsWith('{')) continue
    try {
      const r = JSON.parse(l)
      if (r && typeof r === 'object') return r
    } catch {
      // not JSON: look further up
    }
  }

  return null
}

// send() for run() through the helper. runner(cmd, args, { cwd, waitMs }) -> { stdout } (any exit code). The helper exits 1 or 2 on a refusal: its JSON still counts.
export const helperSend = (path, platform, runner, waitMs) => async req => {
  const { cmd, args, cwd } = helperCommand(path, platform, cliArgvFor(req))
  const out = await runner(cmd, args, { cwd, waitMs: waitMs ?? (req.command === 'fill_code' && req.args[1] ? 150000 : 30000) })
  const r = lastJson(out?.stdout)
  if (!r) throw new Error('unreachable')

  return r
}

// The platform as the hook sees it: the engine gives modules no `process`, so it is read from the environment.
// get(name) -> env value; exists(path) -> boolean.
export async function hostPlatform(get, exists) {
  if ((await get('OS')) === 'Windows_NT') return 'win32'
  try {
    if (await exists('/System/Library/CoreServices')) return 'darwin'
  } catch {
    // not macOS
  }

  return 'linux'
}
