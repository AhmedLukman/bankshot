// Run against a local production build. Two non-host seats observe exactly
// the same match, one with the previous JSON protocol, one with the new stream.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { performance } from 'node:perf_hooks'
import { io } from 'socket.io-client'
import { streamOptions } from '../build/shared/wire.js'

const count = 10
const url = 'http://127.0.0.1:' + Number(process.env.PORT || 3920)
const players = []
const send = async (socket, ...args) => {
  const reply = await socket.timeout(3000).emitWithAck(...args)
  assert.ok(reply.ok, reply.error)
  return reply.session
}
const watch = (socket) => {
  let bytes = 0
  const frames = new Map()
  const receive = (data) => {
    const n = data.byteLength
    bytes += n + (n < 126 ? 2 : n <= 65535 ? 4 : 10)
  }
  const ws = socket.io.engine.transport.ws
  ws.on('message', receive)
  socket.on('frame', (frame) => frames.set(frame.tick, frame))
  return {
    frames,
    stop() {
      ws.off('message', receive)
      return bytes
    },
  }
}

try {
  let code
  for (let i = 0; i < count; i++) {
    const socket = io(url, {
      ...(i === 1
        ? {}
        : { ...streamOptions, auth: { ...streamOptions.auth, prediction: true, volleyHistory: true } }),
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    })
    players.push(socket)
    await new Promise((resolve, reject) => socket.once('connect', resolve).once('connect_error', reject))
    const profile = { name: 'Driver ' + i, color: i, model: i % 3 }
    if (!i) code = (await send(socket, 'create', profile)).code
    else await send(socket, 'join', code, profile)
  }
  const host = players[0]
  await send(host, 'respawn', true)
  await send(host, 'target', 20)
  await delay(100)
  const before = watch(players[1]),
    after = watch(players[2])
  let ended = false
  host.on('room', (room) => {
    if (room.phase === 'finished') ended = true
  })
  const start = performance.now()
  await send(host, 'start')
  let k = 0,
    ping = 0
  // Hold fire and steer continuously, mixing mouse and keyboard input.
  while (performance.now() - start < 60000 && !ended) {
    const elapsed = performance.now() - start
    for (let i = 0; i < count; i++) {
      const phase = (i + k) % 17
      const aim =
        i % 3 === 0 ? { x: 600 + 480 * Math.sin(i + k / 10), y: 360 + 280 * Math.cos(i - k / 8) } : undefined
      players[i].emit('input', {
        seq: i === 1 ? undefined : k + 1,
        up: phase >= 3,
        down: phase < 3,
        left: phase >= 12,
        right: phase < 5,
        fire: true,
        aim,
      })
      if (elapsed >= ping) players[i].emit('pingTime', () => {})
    }
    if (elapsed >= ping) ping += 5000
    k++
    await delay(100)
  }
  const seconds = (performance.now() - start) / 1000
  const bytes = [before.stop(), after.stop()]
  assert.ok(players.every((s) => s.connected))
  let common = 0
  for (const [tick, f] of after.frames) {
    if (!before.frames.has(tick)) continue
    // Per-seat confirmation data isn't part of the public world state.
    const { ack, reload, earlierVolleys, ...world } = f
    assert.ok(Number.isInteger(ack) && Number.isInteger(reload))
    assert.deepEqual(JSON.parse(JSON.stringify(world)), before.frames.get(tick))
    common++
  }
  assert.ok(common > seconds * 20)
  console.log({
    seconds: +seconds.toFixed(2),
    common,
    bytesPerObserver: bytes,
    projectedRoomMBPerHour: bytes.map((n) => +((n * count * 3600) / seconds / 1e6).toFixed(2)),
    reductionPercent: +(100 - (100 * bytes[1]) / bytes[0]).toFixed(2),
  })
  await send(host, 'lobby')
  for (const socket of players.slice().reverse()) await send(socket, 'leave')
} finally {
  for (const socket of players) socket.disconnect()
}
