import assert from 'node:assert/strict'
import test from 'node:test'
import { PacketType, type Packet } from 'socket.io-parser'
import { idle, MAX_PLAYERS, MAX_SHOTS, type Frame, type Input, type Mode } from '../src/shared/protocol.js'
import { Simulation } from '../src/shared/simulation.js'
import { SnapshotDecoder, SnapshotEncoder, withReceipt } from '../src/shared/snapshots.js'
import { serverParser, streamOptions } from '../src/shared/wire.js'

function arena(mode: Mode, respawn: boolean) {
  const players: ConstructorParameters<typeof Simulation>[0] = Array.from({ length: MAX_PLAYERS }, (_, i) => ({
    id: 'player-' + i,
    bot: false,
    team: mode === 'ffa' ? undefined : mode === 'teams' && i % 2 ? 1 : 0,
  }))
  if (mode === 'beast') players.push({ id: 'beast', team: 1, bot: true, boss: true })
  return new Simulation(players, 791, respawn)
}

function roundTrip() {
  const encoder = new SnapshotEncoder()
  const decoder = new SnapshotDecoder()
  let last: Frame | undefined, prior: Frame | undefined
  return (frame: Frame) => {
    const bytes = encoder.encode(frame, last, prior)
    assert.deepEqual(decoder.decode(bytes), frame)
    prior = last
    last = frame
    return bytes
  }
}

test('seeded matches retain exact poses, ammunition, ricochets and respawns in all modes', () => {
  for (const mode of ['ffa', 'teams', 'beast'] as const) {
    for (const respawn of [false, true]) {
      const sim = arena(mode, respawn)
      const check = roundTrip()
      let last = sim.frame()
      const keys = new Map(
        last.tanks.map(({ id }, i) => [id, { ...idle(), up: true, left: i % 2 === 0, fire: true }] as const),
      )
      check(last)
      let bounced = false,
        revived = false
      for (let i = 0; i < 160; i++) {
        sim.step(keys)
        sim.step(keys)
        const frame = sim.frame()
        check(frame)
        bounced ||= frame.shots.some((s) => last.shots.some((p) => p.id === s.id && p.vx !== s.vx))
        revived ||= frame.tanks.some((t, j) => t.alive && !last.tanks[j].alive)
        last = frame
      }
      assert.ok(bounced)
      assert.equal(revived, respawn)
    }
  }
})

test('a full 55-shot volley preserves ownership and exact doubles through bounces and removals', () => {
  const check = roundTrip()
  const frame = arena('beast', true).frame()
  frame.tick = 7100
  for (const tank of frame.tanks) {
    tank.ammo = 0
    for (let i = 0; i < MAX_SHOTS; i++) {
      frame.shots.push({
        id: 300 + frame.shots.length,
        owner: tank.id,
        x: Math.PI + i,
        y: 1 + Number.EPSILON,
        vx: Math.cos(i) * 330,
        vy: -Math.sin(i) * 330,
      })
    }
  }
  assert.equal(frame.shots.length, 55)
  const key = check(frame)
  const bounced = frame.shots.map((s) => ({ ...s, x: s.x + Math.E, y: s.y + 5, vx: -s.vx, vy: -s.vy }))
  check({ ...frame, tick: 7102, shots: bounced })
  const survivors = bounced.filter((_, i) => i % 3 !== 0)
  check({ ...frame, tick: 7104, shots: survivors, pickups: [] })
  // A later write to the reusable encoder must not change an in-flight packet.
  assert.deepEqual(new SnapshotDecoder().decode(key), frame)
})

test('a one-bit prediction miss, signed zero, protection and Beast shield loss survive deltas', () => {
  const check = roundTrip()
  const frame = arena('beast', true).frame()
  const boss = frame.tanks.find((t) => t.id === 'beast')!
  for (const [i, angle] of [0, 0.5, 1 + Number.EPSILON].entries()) {
    const hunter = { ...frame.tanks[0], protected: i === 1 }
    const tank = {
      ...boss,
      x: 100 + i,
      y: i ? -0 : 0,
      angle,
      power: i === 0 ? ('shield' as const) : null,
      alive: i < 2,
    }
    check({ ...frame, tick: 2 * i, tanks: [hunter, tank] })
  }
})

test('adjacent knockout updates preserve exact shot positions and reject skipped baselines', () => {
  const sim = arena('ffa', true)
  const inputs = new Map(sim.currentTanks.map((tank) => [tank.id, { ...idle(), fire: true }]))
  const encoder = new SnapshotEncoder()
  const decoder = new SnapshotDecoder()
  sim.step(inputs)
  sim.step(inputs)
  const first = sim.frame()
  decoder.decode(encoder.encode(first))
  assert.ok(first.shots.length > 5)
  sim.step(inputs)
  const odd = sim.frame()
  odd.tanks[0].alive = false
  const urgent = encoder.encode(odd, first)
  assert.ok(urgent.length < encoder.encode(odd).length / 2)
  assert.deepEqual(decoder.decode(urgent), odd)
  sim.step(inputs)
  const even = sim.frame()
  const follow = encoder.encode(even, odd, first)
  assert.ok(follow.length < encoder.encode(even).length / 2)
  assert.deepEqual(decoder.decode(follow), even)
  const missing = new SnapshotDecoder()
  missing.decode(encoder.encode(first))
  assert.throws(() => missing.decode(follow), /out of sequence/)
  sim.step(inputs)
  sim.step(inputs)
  const normal = sim.frame()
  assert.deepEqual(decoder.decode(encoder.encode(normal, even, odd)), normal)
})

test('odd ticks and changing rosters rebase prediction history before the next delta', () => {
  const sim = arena('ffa', false)
  const check = roundTrip()
  const keys = new Map()
  for (const tick of [0, 2, 3, 5, 7, 9, 11]) {
    while (sim.currentTick < tick) sim.step(keys)
    if (tick === 7) sim.remove('player-3')
    check(sim.frame())
  }
})

test('a missing delta is rejected until a fresh keyframe restores the stream', () => {
  const encode = new SnapshotEncoder()
  const decode = new SnapshotDecoder()
  const f0 = arena('teams', true).frame()
  const f2 = { ...f0, tick: 2 }
  const f4 = { ...f0, tick: 4 }
  const f6 = { ...f0, tick: 6 }
  decode.decode(encode.encode(f0))
  const delta = encode.encode(f4, f2, f0)
  assert.throws(() => decode.decode(delta), /out of sequence/)
  const key = encode.encode(f4)
  assert.ok(delta.length < key.length)
  assert.deepEqual(decode.decode(key), f4)
  assert.deepEqual(decode.decode(encode.encode(f6, f4)), f6)
})

test('per-seat receipts add three bytes without changing shared snapshot bodies or history', () => {
  const encoder = new SnapshotEncoder()
  const decoder = new SnapshotDecoder()
  const start = arena('ffa', true).frame()
  const shared = encoder.encode(start)
  const other = withReceipt(shared, 42, 17)
  const local = withReceipt(shared, 65535, 0)
  assert.equal(local.length, shared.length + 3)
  assert.deepEqual(new SnapshotDecoder().decode(shared), start)
  assert.deepEqual(new SnapshotDecoder().decode(other), { ...start, ack: 42, reload: 17 })
  assert.deepEqual(decoder.decode(local), { ...start, ack: 65535, reload: 0 })
  const next = { ...start, tick: 2 }
  assert.deepEqual(decoder.decode(encoder.encode(next, start)), next)
  assert.throws(() => decoder.decode(local.subarray(0, -1)))
})

test('each missed volley adds four bytes only to the recovering seat', () => {
  const frame = { ...arena('ffa', true).frame(), tick: 9000 }
  const shared = new SnapshotEncoder().encode(frame)
  const earlierVolleys = [{ tick: 8965, lastId: 1311 }, { tick: 8982, lastId: 1324 }]
  const recovered = withReceipt(shared, 512, 16, earlierVolleys)
  const ordinary = withReceipt(shared, 512, 16)
  assert.equal(recovered.length, ordinary.length + 8)
  assert.deepEqual(new SnapshotDecoder().decode(recovered), { ...frame, ack: 512, reload: 16, earlierVolleys })
  assert.deepEqual(withReceipt(shared, 512, 16, []), ordinary)
  assert.deepEqual(new SnapshotDecoder().decode(ordinary), { ...frame, ack: 512, reload: 16 })
  assert.throws(() => new SnapshotDecoder().decode(recovered.subarray(0, -1)))
})

test('one binary snapshot delivers a frame and ordinary lobby events still use text', () => {
  const encoder = new serverParser.Encoder()
  const decoder = new streamOptions.parser.Decoder()
  const received: Packet[] = []
  decoder.on('decoded', (packet) => received.push(packet))
  const frame = arena('beast', false).frame()
  const bytes = new SnapshotEncoder().encode(frame)
  const event = { type: PacketType.EVENT, nsp: '/' }
  assert.deepEqual(encoder.encode({ ...event, data: ['snapshot', bytes] }), [bytes])
  decoder.add(bytes.buffer)
  const [text] = encoder.encode({ ...event, data: ['score', [0, 1], [4, 3]] })
  assert.equal(typeof text, 'string')
  decoder.add(text)
  assert.deepEqual(
    received.map((p) => p.data),
    [
      ['frame', frame],
      ['score', [0, 1], [4, 3]],
    ],
  )
})

test('every keyboard combination takes one byte, or 17 bytes with exact mouse coordinates', () => {
  const encoder = new streamOptions.parser.Encoder()
  const decoder = new serverParser.Decoder()
  const received: Packet[] = []
  decoder.on('decoded', (packet) => received.push(packet))
  for (let flags = 0; flags < 32; flags++) {
    const input: Input = {
      up: !!(flags & 1),
      down: !!(flags & 2),
      left: !!(flags & 4),
      right: !!(flags & 8),
      fire: !!(flags & 16),
    }
    for (const keys of [input, { ...input, aim: { x: Math.PI, y: -0 } }]) {
      const packet = { type: PacketType.EVENT, nsp: '/', data: ['input', keys] }
      const chunks = encoder.encode(packet)
      assert.equal(chunks.length, 1)
      const raw = chunks[0]
      assert.equal(raw.length, keys.aim ? 17 : 1)
      assert.equal(raw[0], flags)
      // A Node Buffer may be a slice of a larger allocation.
      decoder.add(Buffer.concat([Buffer.of(255), raw]).subarray(1))
      assert.deepEqual(received.shift(), packet)
    }
  }
  for (const raw of [new Uint8Array(2), Uint8Array.of(32), new Uint8Array(3), Uint8Array.of(64)]) {
    assert.throws(() => decoder.add(raw), /Invalid control packet/)
  }
})

test('sequenced controls preserve exact aim and use two extra bytes', () => {
  const encoder = new streamOptions.parser.Encoder()
  const decoder = new serverParser.Decoder()
  const received: Packet[] = []
  decoder.on('decoded', (packet) => received.push(packet))
  for (const seq of [0, 1, 128, 256, 65535]) {
    const input = { ...idle(), seq, fire: true, up: true }
    for (const keys of [input, { ...input, aim: { x: -0, y: Math.PI } }]) {
      const packet = { type: PacketType.EVENT, nsp: '/', data: ['input', keys] }
      const [raw] = encoder.encode(packet)
      assert.equal(raw.length, keys.aim ? 19 : 3)
      decoder.add(Buffer.concat([Buffer.of(255), raw]).subarray(1))
      assert.deepEqual(received.shift(), packet)
    }
  }
})
