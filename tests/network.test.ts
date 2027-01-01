import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import { Server } from 'socket.io'
import { io as dial } from 'socket.io-client'
import { attachRooms } from '../src/server/rooms.js'
import type { Room, ToClient, ToServer } from '../src/shared/protocol.js'
import { serverParser, streamOptions } from '../src/shared/wire.js'

test('a leave at ping expiry releases the old seat and permits creating a room after reconnect', async (t) => {
  const http = createServer()
  const io = new Server<ToServer, ToClient>(http, { parser: serverParser })
  const cleanup = attachRooms(io)
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  const addr = http.address()
  assert.ok(addr && typeof addr !== 'string')
  const location = new URL('http://127.0.0.1:' + addr.port)
  let saved = ''
  const globals = {
    location,
    window: { setTimeout },
    history: { replaceState() {} },
    sessionStorage: {
      getItem: () => saved,
      setItem: (_: string, value: string) => {
        saved = value
      },
      removeItem: () => {
        saved = ''
      },
    },
  }
  Object.assign(globalThis, globals)
  const guest = dial(location.origin, { ...streamOptions, forceNew: true })
  const { socket, send } = await import('../src/client/network.js')
  t.after(async () => {
    socket.disconnect()
    guest.disconnect()
    cleanup()
    await io.close()
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key)
  })
  socket.io.reconnectionDelay(30).randomizationFactor(0)
  let roster: Room | undefined
  guest.on('room', (value: Room) => {
    roster = value
  })
  const profile = { name: 'Driver', model: 0, color: 0 }
  await t.waitFor(() => assert.ok(socket.connected && guest.connected))
  assert.ok(await send('create', profile))
  const { code } = JSON.parse(saved)
  assert.ok((await guest.timeout(2000).emitWithAck('join', code, profile)).ok)
  await t.waitFor(() => assert.equal(roster?.players.length, 2))

  // Simulate a sleeping tab's first emit after its heartbeat deadline, before
  // Engine.IO has dispatched disconnect. Socket.IO buffers this packet.
  const previous = socket.id
  Reflect.set(socket.io.engine, '_pingTimeoutTime', Date.now() - 1)
  await send('leave')
  await t.waitFor(() => assert.ok(socket.connected && socket.id !== previous && saved === ''))
  assert.ok(await send('create', profile))
  assert.notEqual(JSON.parse(saved).code, code)
  await t.waitFor(() => assert.equal(roster?.players.length, 1))
  assert.ok(await send('leave'))
})
