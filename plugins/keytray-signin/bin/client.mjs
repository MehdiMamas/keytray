// Keytray agent client. macOS/Linux: one newline-terminated JSON request per Unix-socket connection (docs/agent-protocol.md in keytray).
// Windows: the helper %LOCALAPPDATA%\Keytray\keytray.cmd; WSL: the socket if one exists, else that helper through cmd.exe.
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { helperSend, isWsl, routeFor, run, socketPathFor } from './core.mjs'

export const socketPath = (env = process.env, home = os.homedir(), platform = process.platform) => socketPathFor(env, platform, home)

export function request(sock, obj, waitMs) {
  return new Promise((resolve, reject) => {
    let buf = ''
    let done = false
    const c = net.connect(sock)
    const finish = fn => {
      if (done) return
      done = true
      clearTimeout(timer)
      c.destroy()
      fn()
    }
    const fail = () => finish(() => reject(new Error('unreachable')))
    const timer = setTimeout(fail, waitMs)
    c.on('connect', () => c.write(`${JSON.stringify(obj)}\n`))
    c.on('data', d => {
      buf += d.toString('utf8')
      const i = buf.indexOf('\n')
      if (i < 0) return
      try {
        const r = JSON.parse(buf.slice(0, i))
        finish(() => resolve(r))
      } catch {
        fail()
      }
    })
    c.on('error', fail)
    c.on('close', fail)
  })
}

const socketSend = sock => r => request(sock, r, r.command === 'fill_code' && r.args[1] ? 140000 : 20000)

export const runOnSocket = (op, args, sock = socketPath()) => run(op, args, socketSend(sock))

const MAX_OUT = 1 << 20

// Spawn without a shell, any exit code, killed after waitMs. -> { stdout, code }
export const spawnRunner = (cmd, args, { cwd, waitMs }) => new Promise((resolve, reject) => {
  const chunks = []
  let size = 0
  let done = false
  let child
  const finish = fn => {
    if (done) return
    done = true
    clearTimeout(timer)
    fn()
  }
  const timer = setTimeout(() => finish(() => { child?.kill(); reject(new Error('unreachable')) }), waitMs)
  try {
    child = spawn(cmd, args, { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch (e) {
    return finish(() => reject(e))
  }
  child.stdout.on('data', d => { if (size < MAX_OUT) { chunks.push(d); size += d.length } })
  child.on('error', e => finish(() => reject(e)))
  child.on('close', code => finish(() => resolve({ stdout: Buffer.concat(chunks).toString('utf8'), code })))
})

export async function pickSend(env = process.env, platform = process.platform, home = os.homedir(), runner = spawnRunner) {
  const wsl = platform === 'linux' && (await isWsl(p => fs.readFileSync(p, 'utf8')))
  const route = await routeFor({ env, platform, wsl, home, exists: p => fs.existsSync(p), list: p => fs.readdirSync(p).map(name => ({ name })) })
  if (route?.kind === 'helper') return helperSend(route.path, platform, runner)

  return socketSend(route?.path ?? socketPath(env, home, platform))
}

// CLI: node client.mjs <op> [--tab n] [--wait n]. Always exits 0: the answer is the printed line.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const a = process.argv.slice(2)
  const get = k => { const i = a.indexOf(`--${k}`); return i >= 0 ? a[i + 1] : undefined }
  console.log(await run(a[0], { tabId: get('tab'), wait: get('wait') }, await pickSend()))
}
