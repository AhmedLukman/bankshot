import assert from 'node:assert/strict'
import test from 'node:test'
import { Prediction, visibleShot } from '../src/client/prediction.js'
import { idle, RADIUS, type Frame, type Room, type Tank } from '../src/shared/protocol.js'
import { HZ, PLAYER_RELOAD, SHELL_LIFETIME, Simulation } from '../src/shared/simulation.js'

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

test('countdown heartbeats keep held controls on the first tick and discard completed taps', () => {
  const s = new Simulation([{ id: 'p', bot: false }], 37, true)
  Object.assign(s.currentTanks[0], tank())
  s.walls.splice(4)
  s['pickups'] = []
  const match = { ...room, walls: s.walls }
  let cues = 0
  const p = new Prediction(() => cues++)
  const held = { ...idle(), fire: true, up: true }
  const keys = p.command(held, -241, true)
  p.command(held, -1, true)
  const latest = p.command(held, 239, true)
  const first = snapshot()
  p.receive(first, 'p', match, ping, ping)
  const before = p.draw(first, ping)
  const inputs = new Map([['p', keys]])
  s.step(inputs)
  s.step(inputs)
  const second = { ...s.frame(), ack: keys.seq, reload: s.remainingReload('p') }
  for (let i = 3; i <= 15; i++) s.step(inputs)
  near(before.tanks[0].x, s.currentTanks[0].x)
  near(before.shots[0].x, s.frame().shots[0].x)
  p.receive(second, 'p', match, ping + 2 * dt, ping)
  const after = p.draw(second, ping + 2 * dt)
  near(visibleShot(after.shots[0]).x - visibleShot(before.shots[0]).x, 2 * 5.5 * 0.8)
  assert.equal(cues, 1)
  const repeat = p.draw(second, ping + 3 * dt)
  assert.equal(repeat.shots.length, 2)
  assert.equal(cues, 2)
  assert.notEqual(latest.seq, keys.seq)

  p.reset()
  p.command(held, -100, true)
  p.command(idle(), -1, true)
  p.receive(first, 'p', match, ping, ping)
  const released = p.draw(first, ping)
  assert.equal(released.shots.length, 0)
  assert.equal(released.tanks[0].x, 200)
  assert.equal(cues, 2)
})

test('a steering release just before GO keeps the opening shot aligned with the server', () => {
  const sim = new Simulation([{ id: 'p', bot: false }], 37, true)
  Object.assign(sim.currentTanks[0], tank())
  sim.walls.splice(4)
  sim['pickups'] = []
  const p = new Prediction()
  const turn = p.command({ ...idle(), right: true }, -100, true)
  const stop = p.command(idle(), ping - 40, true)
  const start = snapshot()
  p.receive(start, 'p', { ...room, walls: sim.walls }, ping, ping)
  const fire = p.command({ ...idle(), fire: true }, ping + 1)
  const draw = p.draw(start, 16 * dt)
  for (let tick = 1; tick <= 16; tick++) {
    const keys = tick === 16 ? fire : tick * dt < ping - 40 ? turn : stop
    sim.step(new Map([['p', keys]]))
  }
  const server = sim.frame()
  assert.ok(server.tanks[0].angle > 0)
  near(draw.tanks[0].angle, server.tanks[0].angle)
  near(draw.shots[0].vx, server.shots[0].vx)
  near(draw.shots[0].vy, server.shots[0].vy)
})

test('a countdown roster refresh preserves held drive and fire until GO', () => {
  const p = new Prediction()
  const countdown = { ...room, phase: 'countdown' } as Room
  const roster = snapshot({ tanks: [tank(), tank({ id: 'leaving', x: 600 })] })
  const updated = snapshot()
  p.receive(roster, 'p', countdown, 0, ping)
  p.command({ ...idle(), up: true, fire: true }, 10, true)
  p.receive(updated, 'p', countdown, 100, ping)
  assert.equal(p.draw(updated, 150), updated)
  p.receive(updated, 'p', room, 300, ping)
  const live = p.draw(updated, 300)
  assert.ok(live.tanks[0].x > 200)
  assert.equal(live.shots.length, 1)
  p.reset()
  p.receive(updated, 'p', room, 600, ping)
  assert.equal(p.draw(updated, 600).shots.length, 0)
})

test('a slightly early confirmation before the first draw still cues the local shot once', () => {
  const cues: number[] = []
  const p = new Prediction(() => cues.push(p.fireTime))
  p.receive(snapshot(), 'p', room, 1, 1)
  const tap = p.command({ ...idle(), fire: true }, 31)
  const frame = snapshot({
    tick: 2,
    shots: [{ id: 1, owner: 'p', x: 228.5, y: 200, vx: 330, vy: 0 }],
    ack: tap.seq,
    reload: PLAYER_RELOAD,
  })
  p.receive(frame, 'p', room, 33, 1)
  p.draw(frame, 38)
  p.receive({ ...frame, tick: 4, reload: PLAYER_RELOAD - 2 }, 'p', room, 66, 1)
  assert.deepEqual(cues, [33])
})

test('a single tap beyond the prediction window only cues once, including confirmation', () => {
  const cues: number[] = []
  const p = new Prediction(() => cues.push(p.fireTime))
  const start = snapshot()
  p.receive(start, 'p', room, 500, 500)
  p.command({ ...idle(), fire: true }, 501)
  const release = p.command(idle(), 504)
  assert.equal(p.draw(start, 508).shots.length, 1)
  for (let tick = 2; tick <= 32; tick += 2) {
    const confirmed = tick === 32
    const f = snapshot({
      tick,
      ack: confirmed ? release.seq : 0,
      reload: confirmed ? PLAYER_RELOAD - 1 : 0,
      shots: confirmed ? [{ id: 1, owner: 'p', x: 234, y: 200, vx: 330, vy: 0 }] : [],
    })
    const time = 500 + dt * tick
    p.receive(f, 'p', room, time, 500)
    assert.equal(p.draw(f, time).shots.length, 1)
  }
  assert.deepEqual(cues, [508])
  assert.equal(p.fireTime, 508)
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

test('one update confirming two volleys preserves both ages and the next firing cue', () => {
  const s = new Simulation([{ id: 'p', bot: false }], 37, true)
  Object.assign(s.currentTanks[0], tank())
  s.walls.splice(4)
  s['pickups'] = []
  const match = { ...room, walls: s.walls }
  let cues = 0
  const p = new Prediction(() => cues++)
  p.receive({ ...s.frame(), ack: 0, reload: 0 }, 'p', match, ping, ping)
  const press = p.command({ ...idle(), fire: true }, 15.5 * dt)
  for (let tick = 1; tick <= 14; tick++) s.step(new Map())
  const start = { ...s.frame(), ack: 0, reload: 0 }
  p.receive(start, 'p', match, 14 * dt + ping, ping)
  const inputs = new Map([['p', press]])
  for (let tick = 15; tick <= 34; tick++) s.step(tick < 16 ? new Map() : inputs)
  const frame = {
    ...s.frame(),
    ack: press.seq,
    reload: s.remainingReload('p'),
    earlierVolleys: [{ tick: 16, lastId: s.frame().shots[0].id }],
  }
  p.draw(start, 34 * dt)
  assert.equal(cues, 2)
  p.receive(frame, 'p', match, 34 * dt + ping, ping)
  const confirmed = p.draw(frame, 34 * dt + ping)
  for (const [index, born] of [16, 33].entries()) {
    const shown = visibleShot(confirmed.shots[index])
    near(shown.x, frame.shots[index].x + 5.5 * (15 - (49 - born) * 0.2))
  }
  assert.equal(cues, 2)
  assert.equal(p.draw(frame, 50 * dt).shots.length, 3)
  assert.equal(cues, 3)

  const release = p.command(idle(), 51 * dt)
  const expiry = 16 + SHELL_LIFETIME
  const late = snapshot({ tick: expiry - 2, ack: release.seq, shots: frame.shots })
  p.receive(late, 'p', match, late.tick * dt, 0)
  const remaining = p.draw(late, expiry * dt).shots
  assert.deepEqual(remaining.map((s) => s.id), [frame.shots[1].id])
})

test('recovery after three volleys keeps the middle shell on its own trajectory and expiry tick', () => {
  const p = new Prediction()
  p.receive(snapshot(), 'p', room, ping, ping)
  const shots = [1, 18, 35].map((tick, index) => ({
    id: index + 1,
    owner: 'p',
    x: 223 + 5.5 * (37 - tick),
    y: 200,
    vx: 330,
    vy: 0,
  }))
  const frame = snapshot({
    tick: 36,
    shots,
    earlierVolleys: [{ tick: 1, lastId: 1 }, { tick: 18, lastId: 2 }],
    reload: PLAYER_RELOAD - 1,
  })
  const time = 36 * dt + ping
  p.receive(frame, 'p', room, time, ping)
  const draw = p.draw(frame, time)
  near(visibleShot(draw.shots[1]).x, shots[1].x + 5.5 * (15 - (51 - 18) * 0.2))
  const late = snapshot({ tick: 18 + SHELL_LIFETIME - 1, shots: shots.slice(1) })
  p.receive(late, 'p', room, 5000, 0)
  assert.deepEqual(p.draw(late, 5000 + dt).shots.map((s) => s.id), [3])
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

test('a knockout keeps confirmed shells moving but stops the driver and trigger', () => {
  const p = new Prediction()
  const local = { id: 1, owner: 'p', x: 300, y: 200, vx: 330, vy: 0 }
  const remote = { ...local, id: 2, owner: 'other', y: 300 }
  p.receive(snapshot(), 'p', room, ping, ping)
  const live = snapshot({ tick: 2, shots: [local, remote], reload: PLAYER_RELOAD })
  p.receive(live, 'p', room, ping + 2 * dt, ping)
  const before = p.draw(live, ping + 2 * dt)
  const dead = snapshot({
    tick: 3,
    tanks: [tank({ alive: false, ammo: 4 })],
    shots: [{ ...local, x: local.x + 5.5 }, remote],
    reload: PLAYER_RELOAD - 1,
  })
  p.receive(dead, 'p', room, ping + 3 * dt, ping)
  p.command({ ...idle(), up: true, fire: true }, ping + 3 * dt + 1)
  const after = p.draw(dead, ping + 3 * dt)
  near(visibleShot(after.shots[0]).x - visibleShot(before.shots[0]).x, 5.5 * 0.8)
  const later = p.draw(dead, ping + 6 * dt)
  assert.deepEqual(later.tanks, dead.tanks)
  assert.equal(later.shots.length, 2)
  assert.equal(later.shots[1], remote)
  assert.ok(visibleShot(later.shots[0]).x > visibleShot(after.shots[0]).x)
})

test('a known shell expires before a false contact without dropping other shots or refunding ammo', () => {
  const p = new Prediction()
  const shot = { id: 1, owner: 'p', x: 229, y: 200, vx: -330, vy: 0 }
  const remote = { ...shot, id: 2, owner: 'other' }
  const next = { ...shot, id: 3, y: 300 }
  p.receive(snapshot(), 'p', room, 0, 0)
  let frame = snapshot()
  for (let tick = 2; tick <= SHELL_LIFETIME; tick += 2) {
    const recent = tick === SHELL_LIFETIME
    frame = snapshot({
      tick,
      tanks: [tank({ ammo: recent ? 3 : 4 })],
      shots: recent ? [shot, remote, next] : [shot],
      reload: recent ? PLAYER_RELOAD : Math.max(0, 2 + PLAYER_RELOAD - tick),
    })
    p.receive(frame, 'p', room, tick * dt, 0)
  }
  const before = p.draw(frame, (frame.tick + 1) * dt)
  near(visibleShot(before.shots[0]).x, 223.5)
  const after = p.draw(frame, (frame.tick + 2) * dt)
  assert.deepEqual(after.shots.map((s) => s.id), [2, 3])
  assert.equal(after.shots[0], remote)
  near(after.shots[1].x, 218)
  assert.equal(after.tanks[0].ammo, 3)
  assert.equal(frame.shots.length, 3)
})

test('shell lifetime survives a snapshot stall and resets when the round changes', () => {
  const p = new Prediction()
  const shot = { id: 1, owner: 'p', x: 400, y: 200, vx: 330, vy: 0 }
  p.receive(snapshot(), 'p', room, 0, 0)
  const launched = snapshot({ tick: 2, shots: [shot], reload: PLAYER_RELOAD })
  p.receive(launched, 'p', room, 2 * dt, 0)
  const late = snapshot({ tick: SHELL_LIFETIME, shots: [shot] })
  p.receive(late, 'p', room, late.tick * dt, 0)
  assert.equal(p.draw(late, (late.tick + 1) * dt).shots.length, 1)
  assert.equal(p.draw(late, (late.tick + 2) * dt).shots.length, 0)
  p.reset()
  p.receive(late, 'p', { ...room, round: 2 }, late.tick * dt, 0)
  assert.equal(p.draw(late, (late.tick + 2) * dt).shots.length, 1)
})

test('a burst of buffered frames leaves the next movement and shot immediately responsive', () => {
  const p = new Prediction()
  p.receive(snapshot(), 'p', room, 100, 100)
  let latest = snapshot()
  for (let tick = 2; tick <= 60; tick += 2) {
    latest = snapshot({ tick })
    p.receive(latest, 'p', room, 1100, 100)
  }
  p.command({ ...idle(), up: true, right: true, fire: true }, 1101)
  const draw = p.draw(latest, 1108)
  assert.ok(draw.tanks[0].x > 200)
  assert.ok(draw.tanks[0].angle > 0)
  assert.equal(draw.shots.length, 1)
})

test('an explicit launch receipt survives both clock and tick gaps', () => {
  for (const [tick, time] of [[24, 400], [20, 550]]) {
    const p = new Prediction()
    p.receive(snapshot(), 'p', room, 0, 0)
    const first = { id: 1, owner: 'p', x: 400, y: 200, vx: 330, vy: 0 }
    const shots = [first, { ...first, id: 2, x: 300 }]
    const recovered = snapshot({
      tick,
      shots,
      earlierVolleys: [{ tick: 1, lastId: 1 }],
      reload: 18 + PLAYER_RELOAD - tick,
    })
    p.receive(recovered, 'p', room, time, 0)
    const early = snapshot({ tick: SHELL_LIFETIME, shots })
    p.receive(early, 'p', room, 4500, 0)
    assert.equal(p.draw(early, 4500).shots.length, 2)
    assert.deepEqual(p.draw(early, 4500 + dt).shots.map((s) => s.id), [2])
    assert.equal(p.draw(early, 4500 + 18 * dt).shots.length, 0)
  }
})

test('late confirmation of a held trigger keeps the next outstanding muzzle cue', () => {
  const cues: number[] = []
  const p = new Prediction(() => cues.push(p.fireTime))
  const press = p.command({ ...idle(), fire: true }, -5, true)
  const start = snapshot()
  p.receive(start, 'p', room, ping, ping)
  p.draw(start, ping)
  p.draw(start, 18 * dt)
  assert.deepEqual(cues, [ping, 18 * dt])
  const first = { id: 1, owner: 'p', x: 234, y: 200, vx: 330, vy: 0 }
  const delayed = snapshot({ tick: 2, shots: [first], ack: press.seq, reload: PLAYER_RELOAD - 1 })
  p.receive(delayed, 'p', room, 700, ping)
  assert.equal(p.draw(delayed, 700 + dt).shots.length, 2)
  assert.deepEqual(cues, [ping, 18 * dt])
  const next = snapshot({
    tick: 18,
    shots: [{ ...first, x: 322 }, { ...first, id: 2 }],
    ack: press.seq,
    reload: PLAYER_RELOAD,
  })
  p.receive(next, 'p', room, 700 + 16 * dt, ping)
  assert.equal(p.draw(next, 700 + 18 * dt).shots.length, 3)
  assert.equal(cues.length, 3)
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
