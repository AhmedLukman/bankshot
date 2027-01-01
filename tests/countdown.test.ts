import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { Server } from 'socket.io'
import { attachRooms } from '../src/server/rooms.js'
import { idle, type Frame, type ToClient, type ToServer } from '../src/shared/protocol.js'
import { serverParser } from '../src/shared/wire.js'

test('countdown inputs arriving after GO fire only if the trigger is still held', async (t) => {
  const http = createServer()
  const io = new Server<ToServer, ToClient>(http, { parser: serverParser })
  const cleanup = attachRooms(io, { countdownMs: 350 })
  const queued: (() => void)[] = []
  let delayed = true
  io.on('connection', (client) => {
    client.use(([event], next) => {
      if (delayed && event === 'input') queued.push(next)
      else next()
    })
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  const address = http.address()
  assert.ok(address && typeof address !== 'string')
  const globals = {
    location: new URL('http://127.0.0.1:' + address.port),
    document: { hidden: true },
    history: { replaceState() {} },
    window: { setTimeout },
  }
  Object.assign(globalThis, globals)
  const { socket, send, sendInput } = await import('../src/client/network.js')
  t.after(async () => {
    socket.disconnect()
    cleanup()
    await io.close()
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key)
  })
  await t.waitFor(() => assert.ok(socket.connected))
  assert.ok(await send('create', { name: 'Driver', color: 0, model: 0 }))
  assert.ok(await send('bot'))
  const frames: Frame[] = []
  socket.on('frame', (frame) => frames.push(frame))
  socket.on('room', (room) => {
    if (room.phase === 'playing') {
      delayed = false
      for (const deliver of queued.splice(0)) deliver()
    }
  })
  for (const held of [false, true]) {
    delayed = true
    frames.length = 0
    assert.ok(await send('start'))
    await t.waitFor(() => assert.equal(frames[0]?.tick, 0))
    sendInput({ ...idle(), fire: true, up: true })
    if (!held) sendInput({ ...idle(), up: true })
    await t.waitFor(() => assert.ok(queued.length))
    await t.waitFor(() => assert.ok(frames.some((f) => f.tick >= 8 && f.ack)))
    assert.equal(frames.some((f) => f.reload), held)
    const start = frames[0].tanks[0]
    assert.ok(frames.some((f) => f.tanks[0].x !== start.x || f.tanks[0].y !== start.y))
    assert.ok(await send('lobby'))
  }
})
