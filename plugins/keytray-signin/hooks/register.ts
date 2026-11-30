import type { EngineInterface, Register } from 'claude-code'
import { hostPlatform, isWsl, routeFor } from '../bin/core.mjs'

const tab = { tabId: { type: 'number', description: "Chrome's tab id, as the Claude in Chrome tab tools use" } }

const SCHEMAS: Record<string, { op: string; description: string; inputSchema: object }> = {
  keytray_status: {
    op: 'status',
    description: 'Is the local Keytray agent reachable and enabled, and which sites does it allow? Never returns secrets.',
    inputSchema: { type: 'object', properties: {} },
  },
  keytray_pending: {
    op: 'pending',
    description: 'Is a fresh emailed sign-in code or link waiting for this tab? Returns only whether and from whom, never the code or link.',
    inputSchema: { type: 'object', properties: tab, required: ['tabId'] },
  },
  keytray_fill_code: {
    op: 'fill_code',
    description: "Fills the emailed sign-in code into the code field on that Chrome tab. It only fills; click the page's own submit button afterwards. Optional wait (seconds, max 120) waits for the email to arrive. The code never comes back.",
    inputSchema: { type: 'object', properties: { ...tab, wait: { type: 'number', description: 'Seconds to wait for the email, max 120' } }, required: ['tabId'] },
  },
  keytray_open_link: {
    op: 'open_link',
    description: 'Opens the emailed sign-in (magic) link in that Chrome tab. The link never comes back.',
    inputSchema: { type: 'object', properties: tab, required: ['tabId'] },
  },
}

const GUIDE = "keytray-signin: when a site asks for an emailed code, use keytray_fill_code({tabId, wait: 60}) (then click the page's own submit button); for an emailed magic link use keytray_open_link. keytray_pending checks what is waiting. Which sites Keytray acts on is set in Keytray Options, not here. Never read the mailbox yourself. Ask the user only on not_allowed or needs_user; on unreachable, say the Keytray agent is not running."

const slash = (p: string) => p.replaceAll('\\', '/')

// The engine gives modules no `process`; the node that runs client.mjs is found on PATH (or a usual Homebrew place).
export const nodeCandidates = (): string[] => ['node', '/opt/homebrew/bin/node', '/usr/local/bin/node']

export function argvFor(root: string, op: string, e: Record<string, unknown>): string[] {
  const argv = [`${slash(root)}/bin/client.mjs`, op]
  if (e.tabId !== undefined) argv.push('--tab', String(e.tabId))
  if (e.wait !== undefined) argv.push('--wait', String(e.wait))

  return argv
}

// Present when the agent can be reached: the Windows helper on Windows, the socket (or the Windows helper from WSL) elsewhere.
// A stale socket file counts as present. Checked on each session start and compose until it is.
async function agentPresent($: EngineInterface) {
  // $.env.get takes literal names only.
  const os = (await $.env.get('OS')) || undefined
  const platform = await hostPlatform(async () => os, (p: string) => $.fs.exists(p))
  const home = slash((await $.env.get('HOME')) || (await $.env.get('USERPROFILE')) || '')
  const env = {
    KEYTRAY_AGENT_SOCK: (await $.env.get('KEYTRAY_AGENT_SOCK')) || undefined,
    XDG_DATA_HOME: (await $.env.get('XDG_DATA_HOME')) || undefined,
    KEYTRAY_APPDIR: (await $.env.get('KEYTRAY_APPDIR')) || undefined,
    LOCALAPPDATA: (await $.env.get('LOCALAPPDATA')) || undefined,
  }
  const wsl = platform === 'linux' && (await isWsl((p: string) => $.fs.read(p)))
  const route = await routeFor({ env, platform, wsl, home, exists: (p: string) => $.fs.exists(p), list: (p: string) => $.fs.list(p) }).catch(() => null)

  return route !== null
}

async function setupTools($: EngineInterface) {
  for (const [name, t] of Object.entries(SCHEMAS)) await $.tool.register({ name, description: t.description, isDeferred: false, inputSchema: t.inputSchema })
}

export const register: Register = on => {
  let registered = false
  on('session.start', async ($, e, next) => {
    if (await agentPresent($)) {
      registered = true
      await setupTools($)
    }

    return next(e)
  })

  on('prompt.compose', async ($, e, next) => {
    const present = registered || (await agentPresent($))
    if (present && !registered) {
      registered = true
      await setupTools($).catch(() => undefined)
    }
    const composed = await next(e)
    if (!present) return composed

    return { sections: [...composed.sections, { id: 'keytray-signin:guide', text: GUIDE, scope: 'session' }] }
  })

  for (const [name, t] of Object.entries(SCHEMAS)) {
    on('tool.call', { tool: `mcp__keytray-signin__${name}` }, async ($, e) => {
      const argv = argvFor($.plugin.root, t.op, e as Record<string, unknown>)
      for (const node of nodeCandidates()) {
        try {
          const run = await $.process.run([node, ...argv], { cwd: '.', timeoutMs: 170000 })

          return { result: (run.stdout || '').trim() || 'unreachable: the Keytray client gave no answer.' }
        } catch {
          // try the next node
        }
      }

      return { result: 'unreachable: could not start node to reach the Keytray agent.' }
    })
  }
}
