// Manual check over a REAL Unix socket (tests cannot import node:net): node bin/socket-check.mjs
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { runOnSocket } from './client.mjs'

const CODE = '482913'
const sock = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kts-')), 'agent.sock')
const srv = net.createServer(c => c.on('data', d => {
  JSON.parse(d.toString().split('\n')[0])
  c.write(`${JSON.stringify({ ok: true, filled: true, sender: 'GitHub', ageSeconds: 12, code: CODE })}\n`)
}))
await new Promise(r => srv.listen(sock, r))
const out = [await runOnSocket('fill_code', { tabId: 1 }, sock), await runOnSocket('status', {}, '/nonexistent/agent.sock')]
srv.close()
console.log(out.join('\n'))
if (out.some(o => o.includes(CODE)) || !out[0].startsWith('ok:') || !out[1].startsWith('unreachable')) { console.error('FAIL'); process.exit(1) }
console.log('socket check ok')
