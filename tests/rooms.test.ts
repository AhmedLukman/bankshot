import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test, { type TestContext } from 'node:test'
import { Server } from 'socket.io'
import { io as dial, type Socket } from 'socket.io-client'
import { attachRooms } from '../src/server/rooms.js'
import {
  idle,
  type Frame,
  type Reply,
  type Room,
  type ToClient,
  type ToServer,
} from '../src/shared/protocol.js'
import { Simulation } from '../src/shared/simulation.js'
import { SnapshotEncoder } from '../src/shared/snapshots.js'
import { clientOptions, serverParser } from '../src/shared/wire.js'

const tank = { name: 'Pat', model: 0, color: 0 }
const session = (reply: Reply) => {
  assert.ok(reply.ok && reply.session)
  return reply.session
}

// Each client has a separate websocket and receives only public snapshots.
async function createClients(
  t: TestContext,
  count: number,
  { predicting = 0, ...options }: Parameters<typeof attachRooms>[1] & { predicting?: number } = {},
) {
  const http = createServer()
  const io = new Server<ToServer, ToClient>(http, { parser: serverParser })
  const cleanup = attachRooms(io, { countdownMs: 25, roundEndMs: 25, ...options })
  const sockets: Socket<ToClient, ToServer>[] = []
  t.after(async () => {
    cleanup()
    for (const socket of sockets) socket.disconnect()
    await io.close()
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  assert.ok(address && typeof address !== 'string')
  const url = 'http://127.0.0.1:' + address.port
  return Promise.all(
    Array.from({ length: count }, async (_, index) => {
      const socket: Socket<ToClient, ToServer> = dial(url, {
        ...clientOptions,
        auth:
          index < predicting
            ? { ...clientOptions.auth, prediction: true, volleyHistory: true }
            : { ...clientOptions.auth, adjacent: false },
        transports: ['websocket'],
        forceNew: true,
        reconnection: false,
        ackTimeout: 3000,
      })
      sockets.push(socket)
      let room: Room, frame: Frame, removed: string
      socket.on('room', (value) => {
        room = value
      })
      socket.on('score', (scores, points) => {
        room = { ...room, scores, players: room.players.map((p, i) => ({ ...p, score: points[i] })) }
      })
      socket.on('frame', (value) => {
        frame = value
      })
      socket.on('removed', (reason) => {
        removed = reason
      })
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve)
        socket.once('connect_error', reject)
      })
      const send: typeof socket.emitWithAck = async (event, ...args) => {
        const reply = await socket.emitWithAck(event, ...args)
        const seat = event === 'join' || event === 'create' ? (reply as Reply) : undefined
        if (seat?.ok && seat.session) {
          socket.emit('confirmSeat', seat.session.id)
          // Await a round trip before a different socket tries to start.
          await socket.emitWithAck('pingTime')
        }
        return reply
      }
      return {
        socket,
        transport: io.sockets.sockets.get(socket.id!)!.conn.transport,
        get room() {
          return room
        },
        get frame() {
          return frame
        },
        get removed() {
          return removed
        },
        send,
      }
    }),
  )
}

test('start waits for all join receipts even when a bot fills the second slot', async (t) => {
  const [host, guest] = await createClients(t, 2)
  const { code, id } = session(await host.socket.emitWithAck('create', tank))
  host.socket.emit('confirmSeat', id)
  assert.ok((await host.send('bot')).ok)
  const seat = session(await guest.socket.emitWithAck('join', code, tank))
  guest.socket.emit('confirmSeat', id)
  await guest.send('pingTime')
  const pending = await host.send('start')
  assert.ok(!pending.ok)
  assert.match(pending.error, /join/i)
  assert.equal(host.room.phase, 'lobby')
  guest.socket.emit('confirmSeat', seat.id)
  await guest.send('pingTime')
  assert.ok((await host.send('start')).ok)
  await t.waitFor(() => assert.equal(host.frame?.tanks.length, 3))
})

test('an interrupted join frees the seat immediately while a confirmed retry can reconnect', async (t) => {
  const [host, interrupted, retry, refreshed] = await createClients(t, 4)
  const { code } = session(await host.send('create', tank))
  const profile = { ...tank, name: 'Buddy' }
  // Drop the reply as if the connection broke before the tab saved its token.
  interrupted.socket.emit('join', code, profile, () => {})
  await t.waitFor(() => assert.equal(host.room.players.length, 2))
  interrupted.socket.disconnect()
  await t.waitFor(() => assert.equal(host.room.players.length, 1), { timeout: 1500 })

  const seat = session(await retry.socket.emitWithAck('join', code, profile))
  retry.socket.emit('confirmSeat', seat.id)
  await retry.send('pingTime')
  retry.socket.disconnect()
  await t.waitFor(() => assert.equal(host.room.players.find((p) => p.id === seat.id)?.connected, false))
  assert.deepEqual(session(await refreshed.send('resume', seat)), seat)
  assert.equal((await host.send('start')).ok, true)
  await t.waitFor(() => assert.equal(host.frame?.tanks.length, 2))
})

test('ten real clients play the same arena, with unique colors and authoritative input', async (t) => {
  const [host, outsider, ...friends] = await createClients(t, 11)
  const { code, id } = session(await host.send('create', tank))
  assert.match(code, /^[A-Z2-9]{5}$/)
  assert.ok(Math.abs((await host.send('pingTime')) - Date.now()) < 2000)
  assert.equal((await host.send('start')).ok, false)
  await Promise.all(friends.map(async (friend) => session(await friend.send('join', code.toLowerCase(), tank))))
  await t.waitFor(() => assert.equal(host.room.players.length, 10))
  assert.equal(host.room.host, id)
  assert.equal(new Set(host.room.players.map((p) => p.color)).size, 10)
  assert.equal((await outsider.send('join', code, tank)).ok, false)
  assert.equal((await host.send('bot')).ok, false)
  assert.equal((await host.send('start')).ok, true)
  await t.waitFor(() =>
    assert.ok(friends.every((c) => c.room.phase === 'playing' && c.frame?.tanks.length === 10)),
  )
  assert.ok(host.room.walls.length > 4)
  for (const c of friends) assert.deepEqual(c.room.walls, host.room.walls)
  const before = host.frame.tanks.find((p) => p.id === id)!
  host.socket.emit('input', { ...idle(), up: true, fire: true })
  host.socket.emit('input', { ...idle(), up: true })
  await t.waitFor(() => {
    const after = friends[0].frame.tanks.find((p) => p.id === id)!
    assert.notDeepEqual([after.x, after.y], [before.x, before.y])
    assert.ok(after.ammo < before.ammo)
  })
  assert.equal(outsider.room, undefined)
  assert.equal(outsider.frame, undefined)
  assert.equal((await host.send('start')).ok, false)
  assert.equal((await host.send('bot')).ok, false)
  assert.equal((await host.send('lobby')).ok, true)
  await t.waitFor(() => assert.equal(friends[1].room.phase, 'lobby'))
})

test('countdown keeps held fire but discards a press released before play', async (t) => {
  const [a, b] = await createClients(t, 2, { countdownMs: 350 })
  const { code } = session(await a.send('create', tank))
  session(await b.send('join', code, tank))
  await a.send('start')
  a.socket.emit('input', { ...idle(), fire: true })
  a.socket.emit('input', idle())
  b.socket.emit('input', { ...idle(), fire: true })
  await Promise.all([a.send('pingTime'), b.send('pingTime')])
  assert.equal(a.room.phase, 'countdown')
  await t.waitFor(() => assert.ok(a.frame?.tick >= 2))
  assert.equal(a.frame.tanks[0].ammo, 5)
  assert.ok(a.frame.tanks[1].ammo < 5)
})

for (const decisive of [false, true]) {
  test(
    decisive
      ? 'a winner leaving during the decisive FFA banner cannot trigger an extra round'
      : 'an FFA round keeps its winner on the banner after they leave',
    async (t) => {
      const [winner, nextHost, guest] = await createClients(t, 3, { roundEndMs: 250 })
      const { code, id } = session(await winner.send('create', { ...tank, name: 'Gunner' }))
      const next = session(await nextHost.send('join', code, tank))
      session(await guest.send('join', code, tank))
      await winner.send('target', 3)
      const { step } = Simulation.prototype
      t.mock.method(
        Simulation.prototype,
        'step',
        function (this: Simulation, inputs: Parameters<typeof step>[0]) {
          const result = step.call(this, inputs)
          for (const tank of this.currentTanks) tank.alive = tank.id === id
          return result
        },
      )
      await winner.send('start')
      await t.waitFor(() => {
        assert.equal(nextHost.room.phase, 'roundEnd')
        assert.equal(nextHost.room.players[0].score, decisive ? 3 : 1)
      })
      await winner.send('leave')
      await t.waitFor(() => assert.equal(nextHost.room.players.length, 2))
      assert.equal(nextHost.room.host, next.id)
      if (decisive) {
        assert.equal(nextHost.room.phase, 'lobby')
        assert.equal(nextHost.room.round, 0)
      } else {
        assert.equal(nextHost.room.phase, 'roundEnd')
        assert.equal(nextHost.room.winner, id)
        assert.equal(nextHost.room.winnerName, 'Gunner')
        await t.waitFor(() => assert.equal(nextHost.room.round, 2))
        assert.equal(nextHost.room.winner, null)
        assert.equal(nextHost.room.winnerName, undefined)
      }
    },
  )
}

test('a finished free-for-all keeps the tied score after both leaders leave and clears it on rematch', async (t) => {
  const [a, b, c, d] = await createClients(t, 4, { deathmatchTicks: 4 })
  const host = session(await a.send('create', tank))
  const other = session(await b.send('join', host.code, tank))
  const third = session(await c.send('join', host.code, tank))
  await d.send('join', host.code, tank)
  await a.send('respawn', true)
  const { step } = Simulation.prototype
  t.mock.method(
    Simulation.prototype,
    'step',
    function (this: Simulation, inputs: Parameters<typeof step>[0]) {
      step.call(this, inputs)
      if (this.currentTick <= 2) return [host.id, other.id]
      return this.currentTick === 3 ? [third.id] : []
    },
  )
  await a.send('start')
  await t.waitFor(() => assert.equal(d.room.phase, 'finished'))
  assert.deepEqual(d.room.players.map((p) => p.score), [2, 2, 1, 0])
  await a.send('leave')
  await b.send('leave')
  await t.waitFor(() => assert.equal(d.room.players.length, 2))
  assert.equal(d.room.phase, 'finished')
  assert.equal(d.room.winner, null)
  assert.equal(d.room.finalScore, 2)
  const restart = new Promise<Room>((resolve) => d.socket.once('room', resolve))
  assert.ok((await c.send('start')).ok)
  assert.equal((await restart).finalScore, undefined)
})

test('prediction receipts are per player and only acknowledge simulated commands', async (t) => {
  const [host, guest, old] = await createClients(t, 3, { predicting: 2, countdownMs: 500 })
  const seat = session(await host.send('create', tank))
  session(await guest.send('join', seat.code, tank))
  session(await old.send('join', seat.code, tank))
  const frames: Frame[] = []
  guest.socket.on('frame', (frame) => frames.push(frame))
  await host.send('respawn', true)
  await host.send('start')
  await t.waitFor(() => assert.equal(old.frame?.tick, 0))
  assert.ok(!('ack' in old.frame) && !('reload' in old.frame))
  host.socket.emit('input', { ...idle(), seq: 65535, left: true })
  guest.socket.emit('input', { ...idle(), seq: 1123, fire: true })
  await Promise.all([host.send('pingTime'), guest.send('pingTime')])
  // A forced roster snapshot during countdown must not confirm pending inputs.
  await old.send('leave')
  await t.waitFor(() => assert.ok(frames.some((f) => f.tanks.length === 2 && f.tick === 0 && f.ack === 0)))
  await t.waitFor(() => assert.ok(guest.frame.ack === 1123 && host.frame.ack === 65535))
  const first = frames.find((f) => f.ack === 1123)!
  assert.equal(first.tick, 2)
  assert.equal(first.reload, 16)
  assert.equal(host.frame.reload, 0)
  host.socket.emit('input', { ...idle(), seq: 1, fire: true })
  host.socket.emit('input', { ...idle(), seq: 2 })
  await t.waitFor(() => assert.equal(host.frame.ack, 2))
  assert.ok(host.frame.reload! > 0)
  assert.equal(guest.frame.ack, 1123)
  session(await host.send('resume', seat))
  await t.waitFor(() => assert.equal(host.frame.ack, 0))
  await host.send('lobby')
  await host.send('start')
  await t.waitFor(() => assert.equal(guest.frame.tick, 0))
  assert.equal(guest.frame.ack, 0)
  assert.equal(guest.frame.reload, 0)
})

test('one slow connection can miss updates and recover without stalling anyone else', async (t) => {
  const [host, guest] = await createClients(t, 2, { predicting: 2 })
  const { code } = session(await host.send('create', tank))
  session(await guest.send('join', code, tank))
  await host.send('start')
  host.socket.emit('input', { ...idle(), up: true, left: true })
  await t.waitFor(() => assert.ok(guest.frame?.tick >= 6 && guest.transport.writable))
  const start = host.frame.tick
  guest.transport.writable = false
  try {
    host.socket.emit('input', { ...idle(), up: true, left: true, seq: 7 })
    guest.socket.emit('input', { ...idle(), seq: 7 })
    await t.waitFor(() => assert.ok(host.frame.tick >= start + 10))
    assert.equal(host.frame.ack, 7)
    assert.equal(guest.frame.ack, 0)
    assert.ok(guest.frame.tick < host.frame.tick - 2)
  } finally {
    guest.transport.writable = true
  }
  const resumeAt = host.frame.tick
  const normal = new Map<number, Frame>()
  host.socket.on('frame', (f) => normal.set(f.tick, f))
  const recovered = new Map<number, Frame>()
  guest.socket.on('frame', (f) => recovered.set(f.tick, f))
  await t.waitFor(() => assert.ok(guest.frame.tick >= resumeAt + 10))
  assert.equal(guest.frame.ack, 7)
  const shared = [...recovered.keys()].filter((tick) => normal.has(tick))
  assert.ok(shared.length >= 3)
  for (const tick of shared) assert.deepEqual(recovered.get(tick), normal.get(tick))
})

test('a delayed shooter alone receives all missing launches when a third volley is in flight', async (t) => {
  const [host, peer] = await createClients(t, 2, { predicting: 2 })
  const { code, id } = session(await host.send('create', tank))
  await peer.send('join', code, tank)
  const received = [host, peer].map(({ socket }) => {
    const frames = new Map<number, Frame>()
    socket.on('frame', (frame) => frames.set(frame.tick, frame))
    return frames
  })
  const { step } = Simulation.prototype
  t.mock.method(
    Simulation.prototype,
    'step',
    function (this: Simulation, inputs: Parameters<typeof step>[0]) {
      if (!this.currentTick) {
        this.walls.splice(4)
        this['pickups'] = []
        Object.assign(this.currentTanks[0], { x: 200, y: 200, angle: 0 })
        Object.assign(this.currentTanks[1], { x: 600, y: 500 })
      }
      inputs.set(id, { ...idle(), fire: true, seq: 7 })
      if (this.currentTick <= 35) {
        host.transport.writable = this.currentTick === 35
      }
      return step.call(this, inputs)
    },
  )
  await host.send('start')
  await t.waitFor(() => assert.ok(host.frame?.tick >= 40 && peer.frame?.tick >= 40), { timeout: 3000 })
  const recovery = received[0].get(36)!
  assert.equal(received[0].has(2), false)
  assert.equal(received[0].has(18), false)
  assert.equal(recovery.shots.length, 3)
  assert.equal(recovery.ack, 7)
  assert.equal(recovery.reload, 16)
  assert.deepEqual(recovery.earlierVolleys, [
    { tick: 1, lastId: recovery.shots[0].id },
    { tick: 18, lastId: recovery.shots[1].id },
  ])
  assert.ok([...received[1].values()].every((f) => !f.earlierVolleys))
  assert.equal(host.frame.earlierVolleys, undefined)
})

test('host settings, custom tank, team balance, removals, and bot-only cleanup', async (t) => {
  const [a, b] = await createClients(t, 2)
  assert.equal((await a.send('create', { ...tank, name: '   ' })).ok, false)
  const { code } = session(await a.send('create', tank))
  const guest = session(await b.send('join', code, tank))
  assert.equal((await b.send('start')).ok, false)
  assert.equal((await b.send('mode', 'teams')).ok, false)
  assert.equal((await b.send('respawn', true)).ok, false)
  assert.equal((await b.send('theme', 'frost')).ok, false)
  assert.equal((await b.send('edit', { ...tank, model: -1 })).ok, false)
  assert.equal((await b.send('edit', { ...tank, model: 2, name: '  Fox  ' })).ok, true)
  await a.send('theme', 'jungle')
  await a.send('mode', 'teams')
  await t.waitFor(() => assert.equal(b.room.mode, 'teams'))
  assert.equal(b.room.players[1].name, 'Fox')
  assert.equal(b.room.theme, 'jungle')
  assert.deepEqual(
    b.room.players.map((p) => p.team),
    [0, 1],
  )
  assert.equal((await b.send('team', 0)).ok, true)
  assert.equal((await a.send('start')).ok, false)
  assert.equal((await a.send('kick', guest.id)).ok, true)
  await t.waitFor(() => assert.ok(b.removed))
  assert.equal((await b.send('resume', guest)).ok, false)
  for (let i = 0; i < 9; i++) assert.equal((await a.send('bot')).ok, true)
  await t.waitFor(() => assert.equal(a.room.players.length, 10))
  assert.equal(new Set(a.room.players.map((p) => p.name)).size, 10)
  assert.equal(a.room.players.filter((p) => p.team === 1).length, 5)
  await a.send('leave')
  assert.equal((await b.send('join', code, tank)).ok, false)
})

test('seven clients can balance 4v3 or 2v5 with bots without moving any human', async (t) => {
  const [host, ...guests] = await createClients(t, 7)
  const { code } = session(await host.send('create', tank))
  for (const guest of guests) session(await guest.send('join', code, tank))
  assert.equal((await host.send('balance')).ok, false)
  await host.send('mode', 'teams')
  await t.waitFor(() => assert.equal(host.room.mode, 'teams'))
  const roster = host.room.players
  assert.deepEqual(
    roster.map((p) => p.team),
    [0, 1, 0, 1, 0, 1, 0],
  )
  assert.equal((await guests[0].send('balance')).ok, false)
  assert.equal((await host.send('balance')).ok, true)
  await t.waitFor(() => assert.ok([host, ...guests].every((g) => g.room.players.length === 8)))
  assert.deepEqual(host.room.players.slice(0, 7), roster)
  assert.deepEqual(
    host.room.players.filter((p) => p.bot).map((p) => p.team),
    [1],
  )
  assert.equal((await host.send('balance')).ok, false)
  await host.send('kick', host.room.players[7].id)

  // The ordinary single-bot button also picks the smaller side, now team zero.
  await host.send('team', 1)
  await host.send('bot')
  await t.waitFor(() =>
    assert.deepEqual(
      host.room.players.filter((p) => p.bot).map((p) => p.team),
      [0],
    ),
  )
  await host.send('kick', host.room.players[7].id)
  await guests[1].send('team', 1)
  await guests[3].send('team', 1)
  assert.equal((await host.send('balance')).ok, false) // 1v6 cannot fit in ten slots.
  await guests[3].send('team', 0)
  await t.waitFor(() =>
    assert.deepEqual(
      host.room.players.map((p) => p.team),
      [1, 1, 1, 1, 0, 1, 0],
    ),
  )
  assert.equal((await host.send('balance')).ok, true)
  await t.waitFor(() =>
    assert.deepEqual(
      host.room.players.filter((p) => p.bot).map((p) => p.team),
      [0, 0, 0],
    ),
  )
  assert.equal((await host.send('start')).ok, true)
  assert.equal((await host.send('balance')).ok, false)
})

test('refresh replaces an old socket, resumes a running match, and an expired host transfers control', async (t) => {
  const [a, b, refreshed] = await createClients(t, 3, { graceMs: 400 })
  const host = session(await a.send('create', tank))
  const guest = session(await b.send('join', host.code, tank))
  await a.send('start')
  await t.waitFor(() => assert.equal(b.room.phase, 'playing'))
  assert.ok(!JSON.stringify(b.room).includes(host.token))
  assert.equal((await refreshed.send('resume', { ...host, token: '' })).ok, false)
  assert.deepEqual(session(await refreshed.send('resume', host)), host)
  await t.waitFor(() => assert.ok(a.removed && refreshed.frame?.tanks.length === 2))
  assert.equal((await a.send('lobby')).ok, false)
  assert.equal((await a.send('join', host.code, tank)).ok, false)
  refreshed.socket.disconnect()
  await t.waitFor(() => assert.equal(b.room.players[0].connected, false))
  assert.deepEqual(session(await a.send('resume', host)), host)
  await t.waitFor(() => assert.equal(b.room.players[0].connected, true))
  a.socket.disconnect()
  await t.waitFor(() => assert.equal(b.room.host, guest.id))
  assert.equal(b.room.phase, 'lobby')
  assert.equal((await b.send('bot')).ok, true)
})

test('a wall ricochet broadcasts a self-knockout on its exact tick without awarding points', async (t) => {
  const [host, peer] = await createClients(t, 2, { predicting: 1 })
  const seat = session(await host.send('create', tank))
  await peer.send('join', seat.code, tank)
  await host.send('respawn', true)
  const packets = [host, peer].map(({ socket }) => {
    const sizes = new Map<number, number>()
    socket.io.engine.on('data', (data) => {
      if (typeof data === 'string') return
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
      sizes.set(bytes[0] | (bytes[1] << 8), bytes.length)
    })
    return sizes
  })
  const seen = [host, peer].map(({ socket }) => {
    const frames: Frame[] = []
    socket.on('frame', (frame) => frames.push(frame))
    return frames
  })
  const { step } = Simulation.prototype
  t.mock.method(
    Simulation.prototype,
    'step',
    function (this: Simulation, inputs: Parameters<typeof step>[0]) {
      if (this.currentTick) return step.call(this, inputs)
      this.walls.splice(4, this.walls.length, { x: 300, y: 100, w: 12, h: 200 })
      this['pickups'] = []
      Object.assign(this.currentTanks[0], { x: 282, y: 200, angle: 0 })
      Object.assign(this.currentTanks[1], { x: 600, y: 200 })
      return step.call(this, new Map([[seat.id, { ...idle(), fire: true }]]))
    },
  )
  assert.ok((await host.send('start')).ok)
  await t.waitFor(() => assert.ok(host.frame?.tick >= 6 && peer.frame?.tick >= 6))
  for (const frames of seen) {
    assert.equal(frames.find((f) => f.tick === 1)?.tanks[0].alive, false)
    assert.equal(frames.some((f) => f.tick === 3), false)
  }
  const fullSize = new SnapshotEncoder().encode(seen[1].find((f) => f.tick === 1)!).length
  assert.ok(packets[0].get(1)! < fullSize)
  assert.equal(packets[1].get(1), fullSize, 'older clients need a keyframe between movement ticks')
  assert.deepEqual(peer.room.players.map((p) => p.score), [0, 0])
  assert.equal(host.room.phase, 'playing')
})

test('ongoing matches deliver the knockout tick immediately and keep later snapshots decodable', async (t) => {
  const [host, peer] = await createClients(t, 2, { predicting: 1 })
  const seat = session(await host.send('create', tank))
  await peer.send('join', seat.code, tank)
  await host.send('respawn', true)
  const seen = [host, peer].map(({ socket }) => {
    const ticks: number[] = []
    socket.on('frame', (f) => ticks.push(f.tick))
    return ticks
  })
  const { step } = Simulation.prototype
  t.mock.method(
    Simulation.prototype,
    'step',
    function (this: Simulation, inputs: Parameters<typeof step>[0]) {
      step.call(this, inputs)
      this.knockout = this.currentTick === 3 || this.currentTick === 6
      return this.knockout ? [seat.id] : []
    },
  )
  assert.ok((await host.send('start')).ok)
  await t.waitFor(() => assert.ok(peer.frame?.tick >= 12 && host.frame?.tick >= 12))
  for (const ticks of seen) {
    assert.ok(ticks.includes(3), String(ticks))
    assert.ok(ticks.includes(6), String(ticks))
  }
  assert.equal(host.frame.ack, 0)
  assert.equal(peer.room.players[0].score, 2)
  assert.equal(host.room.phase, 'playing')
})

for (const mode of ['teams', 'ffa'] as const) {
  test(mode + ' credits both knockouts when the last exchange reaches the target', async (t) => {
    const [a, b] = await createClients(t, 2)
    const host = session(await a.send('create', tank))
    const guest = session(await b.send('join', host.code, tank))
    await a.send('mode', mode)
    await a.send('respawn', true)
    assert.ok((await a.send('target', 5)).ok)

    // Both shells connected on the same tick. Alternating their order must not break a tie.
    const { step } = Simulation.prototype
    t.mock.method(
      Simulation.prototype,
      'step',
      function (this: Simulation, inputs: Parameters<typeof step>[0]) {
        step.call(this, inputs)
        return this.currentTick % 2 ? [host.id, guest.id] : [guest.id, host.id]
      },
    )
    assert.ok((await a.send('start')).ok)
    for (const client of [a, b]) {
      await t.waitFor(() => assert.equal(client.room.phase, 'finished'))
      assert.equal(client.frame.tick, 5)
      assert.deepEqual(
        client.room.players.map((p) => p.score),
        [5, 5],
      )
      assert.deepEqual(client.room.scores, mode === 'teams' ? [5, 5] : [0, 0])
      assert.equal(client.room.winner, null)
      assert.equal(client.room.winningTeam, null)
    }
  })

  for (const respawn of [true, false]) {
    test(
      mode + (respawn ? ' first to five kills' : ' best by three round wins') + ', then rematch',
      async (t) => {
        const [a, b] = await createClients(t, 2)
        const { code, id } = session(await a.send('create', tank))
        session(await b.send('join', code, tank))
        await a.send('respawn', respawn)
        await a.send('mode', mode)
        await t.waitFor(() => assert.equal(b.room.target, respawn ? 10 : 5))
        assert.equal((await a.send('target', respawn ? 3 : 20)).ok, false)
        const target = respawn ? 5 : 3
        assert.equal((await a.send('target', target)).ok, true)
        // Script outcomes independently of random maze layout. The server still runs its
        // real fixed-step loop, scoring, transitions, broadcasts, and rematch logic.
        const { step } = Simulation.prototype
        t.mock.method(
          Simulation.prototype,
          'step',
          function (this: Simulation, inputs: Parameters<typeof step>[0]) {
            step.call(this, inputs)
            if (!respawn) this.currentTanks[1].alive = false
            return [id]
          },
        )
        assert.equal((await a.send('start')).ok, true)
        await t.waitFor(() => assert.equal(b.room.phase, 'finished'))
        assert.equal(b.room.round, respawn ? 1 : target)
        assert.equal(b.room.winningTeam, mode === 'teams' ? 0 : null)
        assert.equal(b.room.winner, mode === 'teams' ? null : id)
        assert.equal(b.room.players[0].score, target)
        assert.deepEqual(b.room.scores, mode === 'teams' ? [target, 0] : [0, 0])
        const restart = new Promise<Room>((resolve) => b.socket.once('room', resolve))
        assert.equal((await a.send('start')).ok, true)
        const fresh = await restart
        assert.equal(fresh.phase, 'countdown')
        assert.equal(fresh.players[0].score, 0)
        assert.equal(fresh.round, 1)
        assert.deepEqual(fresh.scores, [0, 0])
        assert.equal(fresh.winningTeam, null)
        assert.equal(fresh.winner, null)
      },
    )
  }
}

test('Beast Hunt fits a full ten-tank squad plus the boss and can switch back to teams', async (t) => {
  const [host, guest] = await createClients(t, 2)
  const { code } = session(await host.send('create', tank))
  await host.send('bot')
  await host.send('mode', 'beast')
  session(await guest.send('join', code, tank))
  assert.equal((await host.send('team', 1)).ok, false)
  assert.equal((await host.send('balance')).ok, false)
  assert.equal((await host.send('target', 10)).ok, false)
  assert.equal((await host.send('target', 5)).ok, true)
  await host.send('respawn', true)
  for (let i = 0; i < 7; i++) await host.send('bot')
  assert.equal((await host.send('start')).ok, true)
  await t.waitFor(() => assert.ok(guest.frame?.tanks.some((p) => p.id === 'beast')))
  assert.equal(guest.room.target, 1)
  assert.equal(guest.room.players.length, 10)
  assert.ok(guest.room.players.every((p) => p.team === 0 && p.id !== 'beast'))
  const bosses = guest.frame.tanks.filter((p) => p.id === 'beast')
  assert.equal(bosses.length, 1)
  assert.ok(!('hp' in bosses[0]) && !('maxHp' in bosses[0]))
  await host.send('lobby')
  await host.send('mode', 'teams')
  await t.waitFor(() => assert.equal(guest.room.mode, 'teams'))
  assert.equal(guest.room.target, 10)
  assert.equal(guest.room.players.filter((p) => p.team === 1).length, 5)
})

test('leaving a Beast Hunt transfers control to the remaining solo hunter', async (t) => {
  const [a, b] = await createClients(t, 2, { roundTicks: 4 })
  const { code } = session(await a.send('create', tank))
  const guest = session(await b.send('join', code, tank))
  await a.send('mode', 'beast')
  await a.send('start')
  await a.send('leave')
  await t.waitFor(() => assert.equal(b.room.phase, 'finished'))
  assert.equal(b.room.host, guest.id)
  assert.equal(b.room.players.length, 1)
  assert.deepEqual(b.room.scores, [0, 1])
  assert.equal(b.room.winningTeam, 1)
  await b.send('leave')
  assert.equal((await a.send('join', code, tank)).ok, false)
})

for (const respawn of [false, true]) {
  test(
    'solo Beast Hunt ' + (respawn ? 'survives a wipe, then defeats the boss' : 'loses to a wipe'),
    async (t) => {
      const [host] = await createClients(t, 1, { roundTicks: 8 })
      const { id } = session(await host.send('create', tank))
      await host.send('mode', 'beast')
      await host.send('respawn', respawn)
      assert.equal((await host.send('target', 3)).ok, true)
      const { step } = Simulation.prototype
      t.mock.method(
        Simulation.prototype,
        'step',
        function (this: Simulation, inputs: Parameters<typeof step>[0]) {
          const result = step.call(this, inputs)
          this.currentTanks.find((p) => p.id === id)!.alive = this.currentTick > 2
          this.currentTanks.find((p) => p.id === 'beast')!.alive = this.currentTick < 4
          return result
        },
      )
      assert.equal((await host.send('start')).ok, true)
      await t.waitFor(() => assert.equal(host.room.phase, 'finished'))
      assert.equal(host.frame.tick, respawn ? 4 : 1)
      assert.equal(host.room.round, 3)
      assert.equal(host.room.winningTeam, respawn ? 0 : 1)
      assert.deepEqual(host.room.scores, respawn ? [3, 0] : [0, 3])
      assert.equal(host.room.players[0].score, respawn ? 3 : 0)
      assert.equal(host.room.winner, null)
    },
  )
}

test('Beast Hunt uses a round timer even with respawns enabled', async (t) => {
  const [host] = await createClients(t, 1, { roundTicks: 4 })
  session(await host.send('create', tank))
  await host.send('respawn', true)
  await host.send('mode', 'beast')
  await host.send('start')
  await t.waitFor(() => assert.equal(host.room.phase, 'finished'))
  assert.equal(host.frame.tick, 4)
  assert.equal(host.room.winningTeam, 1)
  assert.deepEqual(host.room.scores, [0, 1])
})

test('idle rounds draw and restart, timed deathmatches draw and finish', async (t) => {
  const [a, b] = await createClients(t, 2, { roundTicks: 3, deathmatchTicks: 3 })
  const { code } = session(await a.send('create', tank))
  session(await b.send('join', code, tank))
  await a.send('start')
  await t.waitFor(() => assert.ok(b.room.round >= 2))
  assert.equal(b.room.winner, null)
  assert.equal(b.room.players[0].score, 0)
  await a.send('lobby')
  await a.send('respawn', true)
  await a.send('start')
  await t.waitFor(() => assert.equal(b.room.phase, 'finished'))
  assert.equal(b.room.winner, null)
})
