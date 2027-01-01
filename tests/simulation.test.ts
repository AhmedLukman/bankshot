import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MAX_PLAYERS,
  MAX_SHOTS,
  RADIUS,
  WIDTH,
  HEIGHT,
  idle,
  type Team,
  type Wall,
} from '../src/shared/protocol.js'
import { Simulation } from '../src/shared/simulation.js'

const players = Array.from({ length: MAX_PLAYERS }, (_, i) => ({ id: String(i), bot: i > 0 }))
const noKeys = new Map()
const fire = new Map([['0', { ...idle(), fire: true }]])
const forward = new Map([['0', { ...idle(), up: true }]])
const driveSpeed = 184.8
const turnSpeed = 3.95

// Keep the production API restricted to player commands. Fixtures directly place
// stationary targets on an empty firing range to isolate the collision rules.
function range(teams: (Team | undefined)[] = [undefined], respawn = false) {
  const sim = new Simulation(
    teams.map((team, i) => ({ team, id: String(i), bot: false })),
    77,
    respawn,
  )
  sim.walls.splice(4)
  sim['pickups'] = []
  sim['drivers'].forEach(({ tank }, i) => Object.assign(tank, { x: 100 + i * 100, y: 200, angle: 0 }))
  return sim
}

function advance(sim: Simulation, steps: number, input = noKeys) {
  const kills: string[] = []
  for (let i = 0; i < steps; i++) kills.push(...sim.step(input))
  return kills
}

test('tanks drive at full speed forward and three-quarter speed in reverse', () => {
  const sim = range()
  advance(sim, 60, forward)
  const end = sim.frame().tanks[0]
  assert.ok(Math.abs(end.x - 100 - driveSpeed) < 1e-6)
  advance(sim, 60, new Map([['0', { ...idle(), down: true }]]))
  assert.ok(Math.abs(end.x - sim.frame().tanks[0].x - driveSpeed * 0.75) < 1e-6)
})

test('driving through a turn follows a radius of about 46.8 units', () => {
  const sim = range()
  const steering = new Map([['0', { ...idle(), up: true, right: true }]])
  const start = sim.frame().tanks[0]
  advance(sim, 30, steering)
  const end = sim.frame().tanks[0]
  const angle = end.angle - start.angle
  const radius = Math.hypot(end.x - start.x, end.y - start.y) / (2 * Math.sin(angle / 2))
  assert.ok(Math.abs(angle - turnSpeed / 2) < 1e-6)
  assert.ok(Math.abs(radius - 46.8) < 0.02)
})

test('mouse aim turns at keyboard speed, drives toward the pointer and stops there', () => {
  const sim = range()
  const point = new Map([['0', { ...idle(), aim: { x: 100, y: 300 }, up: true }]])
  sim.step(point)
  const start = sim.frame().tanks[0]
  assert.ok(Math.abs(start.angle - turnSpeed / 60) < 1e-6)
  assert.equal(start.y, 200)
  advance(sim, 100, point)
  const end = sim.frame().tanks[0]
  assert.ok(Math.hypot(end.x - 100, end.y - 300) <= 6)
  sim.step(point)
  assert.equal(sim.frame().tanks[0].y, end.y)
})

function clear(x: number, y: number, walls: Wall[]) {
  return walls.every(
    (w) => x + RADIUS < w.x || x - RADIUS > w.x + w.w || y + RADIUS < w.y || y - RADIUS > w.y + w.h,
  )
}

test('generated wall geometry leaves all 96 cells reachable and ten distinct, safe starts', () => {
  for (let seed = 0; seed < 30; seed++) {
    const sim = new Simulation(players, seed)
    const starts = sim.frame().tanks
    assert.equal(starts.length, 10)
    for (const t of starts) {
      assert.ok(clear(t.x, t.y, sim.walls))
      for (const other of starts) {
        if (t !== other) assert.ok(Math.hypot(t.x - other.x, t.y - other.y) >= 90)
      }
    }
    const seen = new Set(['50,45'])
    const queue = [[50, 45]]
    for (const [x, y] of queue) {
      for (const [dx, dy] of [
        [100, 0],
        [-100, 0],
        [0, 90],
        [0, -90],
      ]) {
        const nx = x + dx,
          ny = y + dy
        if (nx < 0 || ny < 0 || nx >= WIDTH || ny >= HEIGHT || seen.has(nx + ',' + ny)) continue
        if (clear(x + dx / 2, y + dy / 2, sim.walls)) {
          queue.push([nx, ny])
          seen.add(nx + ',' + ny)
        }
      }
    }
    assert.equal(seen.size, 96)
  }
})

test('tanks stop flush against a wall and cannot fire through it', () => {
  const sim = range()
  sim.walls.push({ x: 300, y: 100, w: 12, h: 200 })
  const before = sim.frame()
  advance(sim, 120, forward)
  assert.equal(before.tanks[0].x, 100)
  assert.equal(sim.frame().tanks[0].x, 300 - RADIUS)
  assert.deepEqual(sim.step(fire), [])
  assert.equal(sim.frame().tanks[0].alive, false)
})

test('a full line of tanks driving into a wall stays separated before the front tank fires', () => {
  for (const reverseOrder of [false, true]) {
    for (const boosted of [false, true]) {
      const sim = range(Array(MAX_PLAYERS).fill(undefined))
      const line = [...sim['drivers']]
      if (reverseOrder) line.reverse()
      const inputs = new Map<string, ReturnType<typeof idle>>()
      for (const [i, driver] of line.entries()) {
        const { tank } = driver
        Object.assign(tank, { x: 12 + RADIUS + i * 2 * RADIUS, y: 200, angle: Math.PI })
        if (boosted) {
          tank.power = 'speed'
          driver.powerEnd = 480
        }
        inputs.set(tank.id, { ...idle(), up: true })
      }
      advance(sim, 180, inputs)
      const front = line[0].tank
      inputs.get(front.id)!.fire = true
      assert.deepEqual(sim.step(inputs), [])
      assert.equal(front.alive, false)
      for (let i = 1; i < line.length; i++) {
        assert.ok(line[i].tank.alive)
        assert.ok(line[i].tank.x - line[i - 1].tank.x >= 2 * RADIUS - 0.001)
      }
    }
  }
})

test('a banked shot reverses velocity, can destroy its owner and awards no kill', () => {
  const sim = range()
  sim.walls.push({ x: 300, y: 100, w: 12, h: 200 })
  sim.step(fire)
  const outgoing = sim.frame().shots[0]
  advance(sim, 36)
  assert.equal(sim.frame().shots[0].vx, -outgoing.vx)
  assert.deepEqual(advance(sim, 200), [])
  assert.equal(sim.frame().tanks[0].alive, false)
})

test('ammo caps active shells, replenishes after four seconds, and clears on departure', () => {
  const sim = range()
  advance(sim, 100, fire)
  assert.equal(sim.frame().shots.length, MAX_SHOTS)
  assert.equal(sim.frame().tanks[0].ammo, 0)
  advance(sim, 140)
  assert.equal(sim.frame().tanks[0].ammo, 0)
  sim.step(noKeys)
  assert.equal(sim.frame().tanks[0].ammo, 1)
  sim.remove('0')
  assert.deepEqual(sim.frame().shots, [])
  assert.deepEqual(sim.frame().tanks, [])
})

test('friendly fire passes through a teammate and credits one enemy knockout', () => {
  const sim = range([0, 0, 1])
  sim.step(fire)
  assert.deepEqual(advance(sim, 200), ['0'])
  assert.deepEqual(
    sim.frame().tanks.map((t) => t.alive),
    [true, true, false],
  )
})

test('respawn works with or without teams, then protection ends on fire or timeout', () => {
  for (const teams of [
    [0, 1],
    [undefined, undefined],
  ] as const) {
    const sim = range([...teams], true)
    sim.step(fire)
    let kill: string[] = []
    for (let i = 0; i < 30 && !kill.length; i++) kill = sim.step(noKeys)
    assert.deepEqual(kill, ['0'])
    advance(sim, 119)
    assert.equal(sim.frame().tanks[1].alive, false)
    sim.step(noKeys)
    assert.equal(sim.frame().tanks[1].alive, true)
    assert.equal(sim.frame().tanks[1].protected, true)
    if (teams[0] === 0) sim.step(new Map([['1', { ...idle(), fire: true }]]))
    else advance(sim, 75)
    assert.equal(sim.frame().tanks[1].protected, false)
  }
})

test('shield absorbs exactly one shell and spread consumes three rounds', () => {
  const sim = range([undefined, undefined])
  sim['pickups'].push({ id: 7, x: 200, y: 200, kind: 'shield' })
  sim.step(fire)
  assert.equal(sim.frame().tanks[1].power, 'shield')
  advance(sim, 20)
  assert.equal(sim.frame().tanks[1].alive, true)
  assert.equal(sim.frame().tanks[1].power, null)
  sim['pickups'].push({ id: 8, x: 100, y: 200, kind: 'spread' })
  sim.step(fire)
  assert.equal(sim.frame().shots.length, 3)
  assert.equal(sim.frame().tanks[0].ammo, MAX_SHOTS - 3)
  assert.deepEqual(advance(sim, 20), ['0'])
})

test('speed increases movement by 40 percent and expires after eight seconds', () => {
  const sim = range()
  sim['pickups'].push({ id: 7, x: 100, y: 200, kind: 'speed' })
  sim.step(noKeys)
  advance(sim, 60, forward)
  assert.ok(Math.abs(sim.frame().tanks[0].x - (100 + driveSpeed * 1.4)) < 1e-6)
  advance(sim, 420)
  assert.equal(sim.frame().tanks[0].power, null)
})

test('ordinary bots drive and turn at player speed', () => {
  const sim = range([0, 1])
  const [bot, target] = sim['drivers']
  bot.bot = true
  bot.tank.angle = 0.25
  target.tank.x = 400
  sim.step(noKeys)
  assert.ok(Math.abs(bot.tank.angle - (0.25 - turnSpeed / 60)) < 1e-6)
  assert.ok(Math.abs(Math.hypot(bot.tank.x - 100, bot.tank.y - 200) - driveSpeed / 60) < 1e-6)
})

test('nine bots can navigate a full arena, score and complete a round', () => {
  for (const teams of [true, false]) {
    const roster = players.map((p, i) => ({ ...p, team: teams ? ((i % 2) as Team) : undefined }))
    const sim = new Simulation(roster, 42)
    let score = 0,
      finished = false
    for (let i = 0; i < 60 * 45; i++) {
      score += sim.step(noKeys).length
      const { tanks, shots } = sim.frame()
      for (const t of tanks) {
        assert.ok(t.x >= RADIUS && t.x <= WIDTH - RADIUS && t.y >= RADIUS && t.y <= HEIGHT - RADIUS)
        assert.equal(t.ammo + shots.filter((s) => s.owner === t.id).length, MAX_SHOTS)
      }
      const alive = tanks.filter((t) => t.alive)
      if (teams ? new Set(alive.map((t) => Number(t.id) % 2)).size <= 1 : alive.length <= 1) {
        finished = true
        break
      }
    }
    assert.ok(score > 0 && finished)
  }
})

function hunt(squad = 1, respawn = true) {
  return new Simulation(
    [
      ...players.slice(0, squad).map((p) => ({ ...p, team: 0 as const })),
      { id: 'beast', team: 1, bot: true, boss: true },
    ],
    1,
    respawn,
  )
}

function beastRange(squad = 1, respawn = true) {
  const sim = hunt(squad, respawn)
  sim.walls.splice(4)
  sim['pickups'] = []
  const boss = sim['beast']!.tank
  Object.assign(boss, { x: 400, y: 300, angle: Math.PI })
  Object.assign(sim['drivers'][0].tank, { x: 200, y: 300, angle: 0 })
  function incoming(dx: number, dy: number, vx: number, vy: number) {
    sim['shots'].push({
      x: boss.x + dx,
      y: boss.y + dy,
      team: 0,
      owner: '0',
      id: 999,
      born: 0,
      armed: true,
      vx,
      vy,
    })
    sim['drivers'][0].tank.ammo--
  }
  return { sim, boss, incoming }
}

test('Beast uses normal drive and turning rates, with extra speed only during its speed ability', () => {
  for (const power of ['spread', 'shield', 'speed'] as const) {
    const { sim, boss } = beastRange()
    boss.angle = Math.PI - 0.25
    boss.power = power
    sim['beast']!.powerEnd = 30
    const { x, y, angle } = boss
    sim.step(noKeys)
    assert.equal(boss.power, power)
    assert.ok(Math.abs(boss.angle - angle - turnSpeed / 60) < 1e-6)
    const speed = driveSpeed * (power === 'speed' ? 1.4 : 1)
    assert.ok(Math.abs(Math.hypot(boss.x - x, boss.y - y) - speed / 60) < 1e-6)
  }
})

test('Beast ignores shells expiring before impact but reacts on the last live tick', () => {
  for (const [born, dx, blocked] of [
    [1, -24, false],
    [2, -44, false],
    [2, -24, true],
  ] as const) {
    const { sim, boss, incoming } = beastRange()
    sim['tick'] = 240
    incoming(dx, 0, 330, 0)
    sim['shots'][0].born = born
    sim.step(noKeys)
    assert.ok(boss.alive)
    assert.equal(sim['shieldReady'] > 0, blocked)
    if (!blocked) {
      assert.equal(boss.power, 'spread')
      assert.equal(sim.frame().shots.filter((s) => s.owner === 'beast').length, 3)
    }
  }
})

test('Beast dodges a crossing shot, then switches from speed to a three-round volley', () => {
  const { sim, boss, incoming } = beastRange()
  incoming(0, -115, 0, 330)
  advance(sim, 24)
  assert.ok(boss.x < 400 - RADIUS - 5)
  assert.equal(boss.alive, true)
  assert.equal(boss.power, 'speed')
  advance(sim, 10)
  assert.equal(boss.power, 'spread')
  assert.equal(sim.frame().shots.filter((s) => s.owner === 'beast').length, 3)
})

test('Beast finds a bank shot around cover to hit a concealed target', () => {
  const { sim } = beastRange()
  sim.walls.push({ x: 294, y: 245, w: 12, h: 110 })
  sim['beast']!.aimAt = 0
  advance(sim, 20)
  const shot = sim.frame().shots[0]
  assert.ok(shot.vy < 0)
  advance(sim, 50)
  assert.ok(sim.frame().shots.some((s) => s.id === shot.id && s.vy > 0))
  assert.deepEqual(advance(sim, 55), ['beast'])
})

test('Beast blocks one unavoidable hit, dies during shield cooldown and stays down', () => {
  const { sim, boss, incoming } = beastRange()
  incoming(-24, 0, 330, 0)
  assert.deepEqual(sim.step(noKeys), [])
  assert.equal(boss.alive, true)
  assert.equal(boss.power, null)
  assert.equal(sim.frame().shots.length, 0)
  advance(sim, 2)
  incoming(-24, 0, 330, 0)
  assert.deepEqual(sim.step(noKeys), ['0'])
  assert.equal(boss.alive, false)
  advance(sim, 135)
  assert.equal(boss.alive, false)
})

test('an unshielded Beast dies in one hit for every squad size with or without respawns', () => {
  for (let size = 1; size <= MAX_PLAYERS; size++) {
    for (const respawn of [false, true]) {
      const { sim, boss, incoming } = beastRange(size, respawn)
      sim['shieldReady'] = 60
      incoming(-24, 0, 330, 0)
      assert.deepEqual(sim.step(noKeys), ['0'])
      assert.equal(boss.alive, false)
    }
  }
})

test('Beast remains the sole opponent throughout solo and full-squad hunts', () => {
  for (const size of [1, MAX_PLAYERS]) {
    for (const respawn of [false, true]) {
      const sim = hunt(size, respawn)
      const roster = [...players.slice(0, size).map((p) => p.id), 'beast']
      for (let seconds = 14; seconds < 120; seconds += 18) {
        sim['tick'] = seconds * 60 - 1
        sim.step(noKeys)
        assert.deepEqual(
          sim.frame().tanks.map((tank) => tank.id),
          roster,
        )
        assert.deepEqual(
          sim['drivers'].filter((d) => d.team === 1).map((d) => d.tank.id),
          ['beast'],
        )
      }
    }
  }
})
