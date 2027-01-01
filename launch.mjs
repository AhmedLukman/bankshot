import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { launcherOrigin } from './build/server/address.js'

const origin = launcherOrigin()
async function ready() {
  try {
    const res = await fetch(origin + '/api/local-address', { signal: AbortSignal.timeout(700) })
    return res.ok && (await res.json()).game === 'bankshot'
  } catch {
    return false
  }
}

let server
if (!(await ready())) {
  server = spawn(process.execPath, [fileURLToPath(new URL('./build/server/main.js', import.meta.url))], {
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    stdio: 'inherit',
  })
  for (let i = 0; i < 50 && server.exitCode === null; i++) {
    await wait(120)
    if (await ready()) break
  }
  if (!(await ready())) {
    if (server.exitCode === null) server.kill()
    throw new Error('Could not start Bankshot at ' + origin)
  }
  console.log('Keep this window open during play. Press Ctrl+C to close all rooms.')
}
if (process.platform === 'win32' && !process.env.BANKSHOT_NO_OPEN)
  spawn('explorer.exe', [origin], { stdio: 'ignore', windowsHide: true }).unref()
if (server && server.exitCode === null) await once(server, 'exit')
