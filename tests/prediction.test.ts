import assert from 'node:assert/strict'
import test from 'node:test'
import { Prediction, visibleShot } from '../src/client/prediction.js'
import { idle, RADIUS, type Frame, type Room, type Tank } from '../src/shared/protocol.js'
import { HZ, Simulation } from '../src/shared/simulation.js'

const dt = 1000 / HZ
const ping = 250
const room = { phase: 'playing', mode: 'ffa', walls: [], players: [] } as unknown as Room
const tank = (changes: Partial<Tank> = {}): Tank => ({
  id: 'p',
  x: 200,
  y: 200,
  angle: 0,
  ammo: 5,
  power: null,
  alive: true,
  ...changes,
})
const snapshot = (changes: Partial<Frame> = {}): Frame => ({
  tick: 0,
  tanks: [tank()],
  shots: [],
  pickups: [],
  ack: 0,
  reload: 0,
  ...changes,
})
const near = (a: number, b: number, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} vs ${b}`)

test('movement, steering and fire respond on the first draw without touching server state', () => {
  let sounds = 0
  const p = new Prediction(() => sounds++)
  const frame = snapshot({ tanks: [tank(), tank({ id: 'other', x: 500 })] })
  const original = structuredClone(frame)
  p.receive(frame, 'p', room, ping, ping)
  const keys = { ...idle(), up: true, right: true, fire: true }
  p.command(keys, ping + 1)
  Object.assign(keys, idle())
  const draw = p.draw(frame, ping + 8)
  assert.ok(draw.tanks[0].x > 200)
  assert.ok(draw.tanks[0].angle > 0)
  assert.equal(draw.tanks[0].ammo, 4)
  assert.equal(draw.shots.length, 1)
  assert.equal(draw.shots[0].owner, 'p')
  assert.equal(draw.tanks[1], frame.tanks[1])
  p.draw(frame, ping + 10)
  assert.equal(sounds, 1)
  assert.deepEqual(frame, original)
})

test('250 ms of pending input stays in step with real physics through receipts, releases and a bank shot', () => {
  const s = new Simulation([{ id: 'p', bot: false }], 37, true)
  Object.assign(s.currentTanks[0], tank())
  s.walls.splice(4)
  s.walls.push({ x: 340, y: 50, w: 12, h: 400 })
  s['pickups'] = []
  const match = { ...room, walls: s.walls }
  let sounds = 0
  const p = new Prediction(() => sounds++)
  const stream: Frame[] = []
  let keys = { ...idle(), seq: 0 }
  let current = snapshot()
  const lag = 15
  const events = new Map([
    [16, { ...idle(), up: true, fire: true }],
    [17, { ...idle(), up: true }],
    [23, { ...idle(), right: true }],
    [34, { ...idle(), down: true }],
    [41, idle()],
  ])
  let sawBounce = false,
    sawVisibleBounce = false
  for (let step = 0; step < 58; step++) {
    const next = events.get(step)
    if (next) keys = p.command(next, (step - 0.5) * dt)
    if (step) s.step(new Map([['p', keys]]))
    const actual = { ...s.frame(), ack: keys.seq, reload: s.remainingReload('p') }
    stream.push(actual)
    if (step < lag) continue
    if ((step - lag) % 2 === 0) {
      current = stream[step - lag]
      p.receive(current, 'p', match, step * dt, lag * dt)
    }
    const draw = p.draw(current, step * dt)
    near(draw.tanks[0].x, actual.tanks[0].x)
    near(draw.tanks[0].y, actual.tanks[0].y)
    near(draw.tanks[0].angle, actual.tanks[0].angle)
    if (!actual.tanks[0].alive) {
      // Even a predicted self-hit must wait for the real knockout.
      assert.ok(draw.tanks[0].alive)
      assert.equal(draw.shots.length, 1)
      p.receive(actual, 'p', match, (step + lag) * dt, lag * dt)
      assert.equal(p.draw(actual, (step + lag) * dt).tanks[0].alive, false)
      break
    }
    assert.equal(draw.shots.length, actual.shots.length)
    if (actual.shots.length) {
      near(draw.shots[0].x, actual.shots[0].x)
      near(draw.shots[0].vx, actual.shots[0].vx)
      const shown = visibleShot(draw.shots[0])
      assert.ok(shown.x <= 335, 'the preview must stay on this side of the wall')
      sawVisibleBounce ||= shown.vx < 0
      sawBounce ||= actual.shots[0].vx < 0
    }
  }
  assert.ok(sawBounce)
  assert.ok(sawVisibleBounce)
  assert.equal(sounds, 1)
})

test('close spread impacts only hide pellets that touch an opponent, and a dodge restores them', () => {
  const p = new Prediction()
  const match = {
    ...room,
    mode: 'teams',
    players: [
      { id: 'p', team: 0 },
      { id: 'ally', team: 0 },
      { id: 'target', team: 1 },
    ],
  } as Room
  const first = snapshot({
    tanks: [tank({ power: 'spread' }), tank({ id: 'ally', x: 244 }), tank({ id: 'target', x: 289 })],
  })
  p.receive(first, 'p', match, ping, ping)
  p.command({ ...idle(), fire: true }, ping + 1)
  p.command(idle(), ping + 3)
  const draw = p.draw(first, ping + 145)
  assert.deepEqual(
    draw.shots.map((s) => visibleShot(s).contact),
    ['target', undefined, undefined],
  )
  assert.equal(draw.tanks[0].ammo, 2)
  const moved = structuredClone(first)
  moved.tick = 8
  moved.tanks[2].y += 80
  p.receive(moved, 'p', match, ping + 150, ping)
  const corrected = p.draw(moved, ping + 151)
  assert.equal(corrected.shots.length, 3)
  assert.ok(corrected.shots.every((s) => !visibleShot(s).contact))
  assert.ok(corrected.tanks.every((t) => t.alive))
})

test('local latency keeps normal shell timing and remote bullets are never retimed', () => {
  const p = new Prediction()
  const remote = { id: 12, owner: 'b', x: 450, y: 100, vx: -330, vy: 0 }
  const f = snapshot({ shots: [remote] })
  p.receive(f, 'p', room, 3, 3)
  p.command({ ...idle(), fire: true }, 4)
  const draw = p.draw(f, 8 * dt)
  assert.equal(visibleShot(draw.shots[0]), remote)
  near(visibleShot(draw.shots[1]).x, 200 + 23 + 8 * 5.5)
})

for (const outcome of ['hit', 'shield', 'dodge'] as const) {
  test('delayed shell presentation follows the server through a ' + outcome, () => {
    const s = new Simulation(
      [
        { id: 'p', bot: false },
        { id: 'target', bot: false },
      ],
      37,
      true,
    )
    Object.assign(s.currentTanks[0], tank())
    Object.assign(s.currentTanks[1], { x: 450, y: 200, angle: Math.PI / 2 })
    if (outcome === 'shield') {
      s.currentTanks[1].power = 'shield'
      s['drivers'][1].powerEnd = 180
    }
    s.walls.splice(4)
    s['pickups'] = []
    const match = { ...room, walls: s.walls }
    const p = new Prediction()
    const history: Frame[] = []
    let current = snapshot(),
      keys = { ...idle(), seq: 0 }
    let firstContact = 0,
      resumed = false,
      previousX = 0
    for (let tick = 0; tick <= 75; tick++) {
      if (tick === 16 || tick === 18) keys = p.command({ ...idle(), fire: tick === 16 }, (tick - 0.5) * dt)
      if (tick)
        s.step(
          new Map([
            ['p', keys],
            ['target', { ...idle(), up: outcome === 'dodge' && tick >= 42 }],
          ]),
        )
      history.push({ ...s.frame(), ack: keys.seq, reload: s.remainingReload('p') })
      if (tick < 15) continue
      if ((tick - 15) % 2 === 0) {
        current = history[tick - 15]
        p.receive(current, 'p', match, tick * dt, ping)
      }
      const frame = p.draw(current, tick * dt)
      assert.deepEqual(frame.tanks[1], current.tanks[1])
      if (tick === 16) near(visibleShot(frame.shots[0]).x, 228.5)
      if (tick >= 16 && tick < 69) {
        assert.equal(frame.shots.length, 1)
        assert.equal(frame.tanks[0].ammo, 4)
      }
      if (!frame.shots.length) continue
      const sample = visibleShot(frame.shots[0])
      if (sample.contact) {
        assert.equal(sample.contact, 'target')
        firstContact ||= tick
      } else {
        if (firstContact) resumed = true
        // No stall or backwards jump at the speculative/confirmed ID handoff.
        assert.ok(sample.x > previousX)
        previousX = sample.x
      }
    }
    assert.equal(current.tanks[1].alive, outcome !== 'hit')
    assert.equal(current.tanks[1].power, null)
    if (outcome === 'dodge') {
      assert.ok(!firstContact || resumed)
      assert.ok(current.shots[0].x > 450)
    } else {
      // The server's hit arrives at step 69. Keep the visible gap below 150 ms.
      assert.ok(firstContact > 60 && firstContact < 69)
      assert.equal(current.shots.length, 0)
    }
  })
}

test('a fast tap survives release, spread fires once, and existing ammo and reload limits hold', () => {
  for (const [ammo, reload, count] of [
    [5, 0, 3],
    [2, 0, 1],
    [0, 0, 0],
    [5, 17, 0],
  ]) {
    let sounds = 0
    const p = new Prediction(() => sounds++)
    const frame = snapshot({ tanks: [tank({ ammo, power: 'spread' })], reload })
    p.receive(frame, 'p', room, ping, ping)
    p.command({ ...idle(), fire: true }, ping + 2)
    p.command(idle(), ping + 3)
    const draw = p.draw(frame, ping + 9)
    assert.equal(draw.shots.length, count)
    assert.equal(draw.tanks[0].ammo, ammo - count)
    assert.equal(sounds, count ? 1 : 0)
  }
})

test('held fire keeps five shell slots in sync without duplicate volleys, sounds or ammo refunds', () => {
  const s = new Simulation([{ id: 'p', bot: false }], 37, true)
  Object.assign(s.currentTanks[0], tank())
  s.walls.splice(4)
  s['pickups'] = []
  let sounds = 0
  const simRoom = { ...room, walls: s.walls }
  const p = new Prediction(() => sounds++)
  const history: Frame[] = []
  let active = snapshot()
  let keys = { ...idle(), seq: 0 }
  for (let step = 0; step <= 125; step++) {
    if (step >= 16 && (step - 16) % 14 === 0) keys = p.command({ ...idle(), fire: true }, (step - 0.5) * dt)
    if (step) s.step(new Map([['p', keys]]))
    const real = s.frame()
    history.push({ ...real, ack: keys.seq, reload: s.remainingReload('p') })
    if (step < 15) continue
    if (step % 2 === 1) {
      active = history[step - 15]
      p.receive(active, 'p', simRoom, step * dt, ping)
    }
    const view = p.draw(active, step * dt)
    assert.equal(view.shots.length, real.shots.length)
    assert.equal(view.tanks[0].ammo, real.tanks[0].ammo)
    assert.equal(new Set(view.shots.map((shot) => shot.id)).size, view.shots.length)
    assert.equal(sounds, real.shots.length)
    for (let i = 0; i < view.shots.length; i++) near(view.shots[i].x, real.shots[i].x)
  }
  assert.equal(sounds, 5)
})

test('wall collisions, speed boost and mouse steering use the shared movement limits', () => {
  const p = new Prediction()
  const frame = snapshot({ tanks: [tank({ power: 'speed' })] })
  const w = { x: 245, y: 20, w: 12, h: 400 }
  p.receive(frame, 'p', { ...room, walls: [w] }, 0, 0)
  p.command({ ...idle(), up: true }, 1)
  near(p.draw(frame, dt).tanks[0].x, 200 + (184.8 * 1.4) / HZ)
  near(p.draw(frame, 200).tanks[0].x, w.x - RADIUS)
  p.command({ ...idle(), aim: { x: 227, y: 500 } }, 201)
  near(p.draw(frame, 200 + dt).tanks[0].angle, 3.95 / HZ)
})

test('reconciliation smooths disagreement but never invents a kill or slides across a respawn', () => {
  const p = new Prediction()
  const start = snapshot({ tanks: [tank(), tank({ id: 'enemy', x: 270 })] })
  p.receive(start, 'p', room, 0, 0)
  const seq = p.command({ ...idle(), fire: true, up: true }, 1).seq
  const draw = p.draw(start, 150)
  assert.ok(draw.tanks.every((t) => t.alive))
  assert.ok(draw.shots[0].x < 270)
  assert.ok(draw.tanks[0].x <= 270 - 2 * RADIUS)
  const stop = p.command(idle(), 151)
  const corrected = snapshot({ tick: 10, tanks: [tank({ x: 210 })], ack: stop.seq })
  p.receive(corrected, 'p', room, 10 * dt, 0)
  assert.ok(p.draw(corrected, 10 * dt).tanks[0].x > 210)
  near(p.draw(corrected, 10 * dt + 350).tanks[0].x, 210, 0.1)
  const dead = snapshot({ tick: 12, tanks: [tank({ alive: false })], ack: seq })
  p.receive(dead, 'p', room, 12 * dt, 0)
  assert.equal(p.draw(dead, 13 * dt), dead)
  const spawn = snapshot({ tick: 132, tanks: [tank({ x: 800, protected: true })], ack: stop.seq })
  p.receive(spawn, 'p', room, 132 * dt, ping)
  assert.deepEqual(p.draw(spawn, 132 * dt).tanks, spawn.tanks)
  p.command({ ...idle(), up: true }, 132 * dt + 1)
  p.reset()
  assert.equal(p.draw(spawn, 133 * dt), spawn)
})

test('a late packet can use already simulated shell flight without exceeding the stall cap', () => {
  const p = new Prediction()
  const f = snapshot({ tick: 100, shots: [{ id: 88, owner: 'p', x: 400, y: 200, vx: 330, vy: 0 }] })
  p.receive(f, 'p', room, 350, 350)
  const x = (at: number) => visibleShot(p.draw(f, at).shots[0]).x
  // 50 ms after this packet, tank prediction has reached its 400 ms limit.
  // The display still has unused shell positions along the simulated path.
  near(x(500) - x(400), 33)
  near(x(1000), 400 + 24 * 5.5)
  near(x(90000), x(1000))
})

test('old servers, countdown and stale snapshots do not drive an unbounded simulation', () => {
  const p = new Prediction()
  const frame = snapshot()
  p.receive(frame, 'p', { ...room, phase: 'countdown' }, 0, ping)
  p.command({ ...idle(), up: true }, 1, true)
  assert.equal(p.draw(frame, 200), frame)
  p.receive(frame, 'p', room, 1000, ping)
  const last = p.draw(frame, 1500)
  assert.ok(last.tanks[0].x > 200)
  assert.deepEqual(p.draw(frame, 90000), last)
  const old = snapshot({ ack: undefined, reload: undefined })
  p.receive(old, 'p', room, 1510, 120)
  assert.equal(p.draw(old, 1520), old)
})
