import {
  WIDTH,
  HEIGHT,
  RADIUS,
  SHOT_RADIUS,
  MAX_SHOTS,
  idle,
  type Frame,
  type Input,
  type Pickup,
  type Power,
  type Shot,
  type Tank,
  type Team,
  type Vec,
  type Wall,
} from './protocol.js'

const COLS = 12,
  ROWS = 8,
  CELLS = COLS * ROWS
const CW = WIDTH / COLS,
  CH = HEIGHT / ROWS,
  WALL = 12
export const HZ = 60,
  SHELL = 330,
  SHELL_LIFETIME = HZ * 4,
  PLAYER_RELOAD = 17
const DRIVE = 184.8,
  TURN = 3.95,
  PICKUP_RADIUS = 13
const POWERS: Power[] = ['shield', 'spread', 'speed']
type MovingShot = Shot & { armed: boolean }
type Projectile = MovingShot & { born: number; team?: Team }
type Driver = {
  tank: Tank
  bot: boolean
  velocity?: Vec
  steering?: Input
  team?: Team
  respawn: number
  reload: number
  powerEnd: number
  aimAt: number
  offset: number
}

function randomStream(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

const centers: Vec[] = Array.from({ length: CELLS }, (_, i) => ({
  x: ((i % COLS) + 0.5) * CW,
  y: (Math.floor(i / COLS) + 0.5) * CH,
}))
const idleInput = /* @__PURE__ */ idle()
const cell = (p: Vec) => Math.floor(p.x / CW) + COLS * Math.floor(p.y / CH)
const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y)
const bearing = (from: Vec, to: Vec) => Math.atan2(to.y - from.y, to.x - from.x)

// Randomized Kruskal with extra openings so players can flank each other.
function maze(random: () => number) {
  const neighbors: number[][] = Array.from({ length: CELLS }, () => [])
  const group = Array.from({ length: CELLS }, (_, i) => i)
  const edges: [number, number][] = []
  for (let i = 0; i < CELLS; i++) {
    if (i % COLS < COLS - 1) edges.push([i, i + 1])
    if (i + COLS < CELLS) edges.push([i, i + COLS])
  }
  while (edges.length) {
    const i = Math.floor(random() * edges.length)
    const [a, b] = edges[i]
    edges[i] = edges[edges.length - 1]
    edges.pop()
    const from = group[a],
      to = group[b]
    if (from === to && random() > 0.3) continue
    neighbors[a].push(b)
    neighbors[b].push(a)
    for (let n = 0; n < CELLS; n++) if (group[n] === from) group[n] = to
  }
  const walls: Wall[] = [
    { x: 0, y: 0, w: WIDTH, h: WALL },
    { x: 0, y: HEIGHT - WALL, w: WIDTH, h: WALL },
    { x: 0, y: 0, w: WALL, h: HEIGHT },
    { x: WIDTH - WALL, y: 0, w: WALL, h: HEIGHT },
  ]
  // Keep each straight run continuous, including the collision surface at joins.
  for (const horizontal of [true, false]) {
    const [across, along, size, stride] = horizontal ? [ROWS, COLS, CW, CH] : [COLS, ROWS, CH, CW]
    for (let i = 1; i < across; i++) {
      let run: Wall | undefined
      for (let j = 0; j < along; j++) {
        const index = horizontal ? i * COLS + j : j * COLS + i
        if (neighbors[index].includes(index - (horizontal ? COLS : 1))) {
          run = undefined
          continue
        }
        if (!run) {
          const x = (horizontal ? j * size : i * stride) - WALL / 2
          const y = (horizontal ? i * stride : j * size) - WALL / 2
          run = { x, y, w: WALL, h: WALL }
          walls.push(run)
        }
        if (horizontal) run.w += size
        else run.h += size
      }
    }
  }
  return { walls, neighbors }
}

// Separating axes between a line segment and each padded wall rectangle.
function visible(a: Vec, b: Vec, walls: Wall[], padding: number) {
  const dx = b.x - a.x,
    dy = b.y - a.y
  const absX = Math.abs(dx),
    absY = Math.abs(dy)
  const sumX = a.x + b.x,
    sumY = a.y + b.y
  for (const w of walls) {
    const x = sumX - (2 * w.x + w.w),
      width = w.w + padding * 2
    if (Math.abs(x) > width + absX) continue
    const y = sumY - (2 * w.y + w.h),
      height = w.h + padding * 2
    if (Math.abs(y) > height + absY) continue
    if (Math.abs(dx * y - dy * x) <= absX * height + absY * width) return false
  }
  return true
}

// Preserve wall order and keep a second radius of margin for corrections at
// corners. Refresh when the public wall list changes, e.g. for a custom arena.
export class CollisionWalls {
  private cells: Wall[][] = []
  private snapshot: Wall[] = []

  sync(walls: Wall[]) {
    if (this.cells.length && this.snapshot.length === walls.length) {
      let i = 0
      for (; i < walls.length; i++) {
        const a = walls[i],
          b = this.snapshot[i]
        if (a.x !== b.x || a.y !== b.y || a.w !== b.w || a.h !== b.h) break
      }
      if (i === walls.length) return
    }
    this.snapshot = walls.map((w) => ({ ...w }))
    this.cells = centers.map(({ x, y }) =>
      this.snapshot.filter(
        (w) =>
          w.x <= x + CW / 2 + 2 * RADIUS &&
          w.x + w.w >= x - CW / 2 - 2 * RADIUS &&
          w.y <= y + CH / 2 + 2 * RADIUS &&
          w.y + w.h >= y - CH / 2 - 2 * RADIUS,
      ),
    )
  }

  near(point: Vec) {
    return this.cells[cell(point)] ?? this.snapshot
  }
}

export function resolveWalls(body: Vec, radius: number, walls: CollisionWalls, shot?: MovingShot) {
  const nearby = walls.near(body)
  for (let i = 0; i < nearby.length; i++) {
    const w = nearby[i]
    if (
      body.x <= w.x - radius ||
      body.x >= w.x + w.w + radius ||
      body.y <= w.y - radius ||
      body.y >= w.y + w.h + radius
    )
      continue
    const dx = body.x - Math.max(w.x, Math.min(body.x, w.x + w.w))
    const dy = body.y - Math.max(w.y, Math.min(body.y, w.y + w.h))
    const length = Math.hypot(dx, dy)
    if (!length || length >= radius) continue
    const nx = dx / length,
      ny = dy / length
    body.x += nx * (radius - length)
    body.y += ny * (radius - length)
    if (shot) {
      const dot = nx * shot.vx + ny * shot.vy
      if (dot >= 0) continue
      shot.vx -= 2 * dot * nx
      shot.vy -= 2 * dot * ny
      shot.armed = true
    }
  }
}

const single = [0] as const
const spread = [0, -0.27, 0.27] as const
export function volley(tank: Tank): readonly number[] {
  return tank.power === 'spread' && tank.ammo >= 3 ? spread : single
}

function substeps(travel: number) {
  const steps = Math.ceil(travel / (SHOT_RADIUS * 0.65))
  return { steps, scale: travel / (SHELL * steps) }
}
const muzzle = substeps(SHELL / HZ + (RADIUS + SHOT_RADIUS))
const flight = substeps(SHELL / HZ)

// Trace the muzzle from the center too, so firing into a wall never skips it.
// The server checks for a hit after every substep, including ricochets.
export function projectileStep<T extends MovingShot>(
  shot: T,
  walls: CollisionWalls,
  first: boolean,
  onStep?: (shot: T) => boolean,
): boolean {
  const { steps, scale } = first ? muzzle : flight
  for (let i = 0; i < steps; i++) {
    shot.x += shot.vx * scale
    shot.y += shot.vy * scale
    resolveWalls(shot, SHOT_RADIUS, walls, shot)
    if (onStep?.(shot)) return false
  }
  return true
}

// Each cell reuses its BFS tree. Discovery order breaks distance ties just as
// a search stopping at the first occupied cell does.
type Routes = { prev: Int16Array; order: Uint8Array }
function routesFrom(origin: number, neighbors: number[][]): Routes {
  const prev = new Int16Array(CELLS).fill(-1)
  const order = new Uint8Array(CELLS)
  prev[origin] = origin
  const queue = [origin]
  for (const i of queue) {
    for (const j of neighbors[i]) {
      if (prev[j] !== -1) continue
      prev[j] = i
      order[j] = queue.length
      queue.push(j)
    }
  }
  return { prev, order }
}

// A shared movement model keeps evasive maneuvers subject to wall collisions,
// turn speed and reverse thrust, even when the Beast previews a route.
export function move(t: Tank, input: Input, walls: CollisionWalls) {
  let throttle = Number(input.up) - Number(input.down)
  const turnLimit = TURN / HZ
  if (input.aim) {
    if (Math.abs(t.x - input.aim.x) > 6 || Math.abs(t.y - input.aim.y) > 6 || dist(t, input.aim) > 6) {
      const delta = bearing(t, input.aim) - t.angle
      const turn = Math.atan2(Math.sin(delta), Math.cos(delta))
      t.angle += Math.max(-turnLimit, Math.min(turnLimit, turn))
      if (Math.abs(turn) > 0.85 && throttle > 0) throttle = 0
    } else if (throttle > 0) throttle = 0
  } else {
    t.angle += (Number(input.right) - Number(input.left)) * turnLimit
  }
  if (throttle) {
    const speed = DRIVE * (t.power === 'speed' ? 1.4 : 1) * (throttle < 0 ? 0.75 : 1)
    t.x += (Math.cos(t.angle) * throttle * speed) / HZ
    t.y += (Math.sin(t.angle) * throttle * speed) / HZ
  }
  resolveWalls(t, RADIUS, walls)
}

const LOOKAHEAD = 24

// Lead moving targets, shortening the lead when a wall cuts off the intercept.
function intercept(tank: Tank, target: Driver, walls: Wall[]): Vec {
  const t = target.tank,
    v = target.velocity
  if (!v || (!v.x && !v.y)) return t
  let point: Vec = t
  for (let i = 0; i < 3; i++) {
    const time = Math.min(0.8, (dist(tank, point) - RADIUS - SHOT_RADIUS) / SHELL)
    const next = { x: t.x + v.x * time, y: t.y + v.y * time }
    if (!visible(t, next, walls, RADIUS - 1) || !visible(tank, next, walls, SHOT_RADIUS)) break
    point = next
  }
  return point
}

// Mirror a hidden target across a wall and check both legs of a one-bank shot.
function bank(tank: Tank, target: Tank, walls: Wall[]): Vec | undefined {
  for (const wall of walls) {
    const vertical = wall.h > wall.w
    const a = vertical ? tank.x : tank.y,
      b = vertical ? target.x : target.y
    const lo = vertical ? wall.x : wall.y,
      hi = lo + (vertical ? wall.w : wall.h)
    if (!((a < lo && b < lo) || (a > hi && b > hi))) continue
    const face = a < lo ? lo - SHOT_RADIUS : hi + SHOT_RADIUS
    const fraction = (face - a) / (2 * face - a - b)
    const contact = vertical
      ? { x: face, y: tank.y + (target.y - tank.y) * fraction }
      : { y: face, x: tank.x + (target.x - tank.x) * fraction }
    const along = vertical ? contact.y - wall.y : contact.x - wall.x
    if (along < 8 || along > (vertical ? wall.h : wall.w) - 8 || dist(tank, contact) < 55) continue
    if (visible(tank, contact, walls, SHOT_RADIUS - 0.1) && visible(target, contact, walls, SHOT_RADIUS - 0.1))
      return contact
  }
}

// Simulate nearby shells through their bounces, then compare control sequences
// over 400 ms. A clean firing lane is preferred unless it risks a collision.
const evasiveTurns = [
  { up: true, down: false, left: true, right: false, fire: false },
  { up: false, down: true, left: true, right: false, fire: false },
  { up: true, down: false, left: false, right: true, fire: false },
  { up: false, down: true, left: false, right: true, fire: false },
]

function evade(
  tank: Tank,
  planned: Input,
  shots: Projectile[],
  walls: CollisionWalls,
  paths: Float64Array,
  tick: number,
) {
  // Store each predicted path as interleaved coordinates. An unarmed shell
  // cannot hit its owner yet, so it is infinitely far away for that sample.
  const stride = 2 * LOOKAHEAD
  let end = 0
  for (const s of shots) {
    if (s.owner !== tank.id && s.team === 1) continue
    if (Math.abs(s.x - tank.x) >= 255 || Math.abs(s.y - tank.y) >= 255 || dist(s, tank) >= 255) continue
    const remaining = Math.min(LOOKAHEAD, s.born + SHELL_LIFETIME - tick)
    if (remaining <= 0) continue
    const copy = { ...s }
    const pathEnd = end + stride
    for (let step = 0; step < remaining; step++) {
      for (let i = 0; i < 2; i++) {
        copy.x += copy.vx / (2 * HZ)
        copy.y += copy.vy / (2 * HZ)
        resolveWalls(copy, SHOT_RADIUS, walls, copy)
      }
      paths[end++] = copy.armed || copy.owner !== tank.id ? copy.x : Infinity
      paths[end++] = copy.y
    }
    // Keep the stride fixed without reusing samples past the shell's lifetime.
    if (end < pathEnd) paths.fill(Infinity, end, pathEnd)
    end = pathEnd
  }
  if (!end) return { input: planned, danger: false }

  const safe = RADIUS + SHOT_RADIUS + 8
  let best = -Infinity,
    input = planned
  const candidates = [
    planned,
    { ...planned, up: !planned.up, down: planned.up },
    { ...planned, up: false, down: false },
    ...evasiveTurns,
  ]
  for (const command of candidates) {
    const copy = { ...tank }
    let safety = safe
    // Later samples can only lower the minimum clearance.
    for (let i = 0; i < LOOKAHEAD && safety > best; i++) {
      move(copy, command, walls)
      for (let j = i * 2; j < end; j += stride) {
        const dx = copy.x - paths[j]
        if (Math.abs(dx) >= safety) continue
        const dy = copy.y - paths[j + 1]
        if (Math.abs(dy) >= safety) continue
        safety = Math.min(safety, Math.hypot(dx, dy) + i * 0.25)
      }
    }
    if (safety > best) {
      input = command
      best = safety
    }
    if (best >= safe) break
  }
  return { input, danger: best < RADIUS + SHOT_RADIUS + 2 }
}

export class Simulation {
  readonly walls: Wall[]
  private readonly neighbors: number[][]
  private readonly random: () => number
  private drivers: Driver[] = []
  private tanks: Tank[] = []
  private readonly routes: Routes[] = []
  private readonly collisionWalls = new CollisionWalls()
  private predictedPaths = new Float64Array(0)
  private readonly enemies: Tank[] = []
  private readonly active: Driver[] = []
  private readonly commands: Input[] = []
  private shots: Projectile[] = []
  private kills: string[] = []
  // Includes self-hits, which have no scoring credit in step()'s return value.
  knockout = false
  private pickups: Pickup[] = []
  private tick = 0
  private serial = 0
  private beast?: Driver
  private beastCommand?: Input
  private shieldReady = 0

  constructor(
    players: { id: string; bot: boolean; team?: Team; boss?: boolean }[],
    seed = Math.random() * 0x100000000,
    private readonly respawn = false,
  ) {
    this.random = randomStream(seed)
    const layout = maze(this.random)
    this.walls = layout.walls
    this.neighbors = layout.neighbors
    for (const { id, bot, team, boss } of players) {
      const tank: Tank = { ...this.spawn(team), id, alive: true, ammo: MAX_SHOTS, power: null }
      const driver = {
        tank,
        bot,
        team,
        respawn: 0,
        reload: 0,
        powerEnd: 0,
        aimAt: 32,
        offset: this.random() * Math.PI * 2,
      }
      if (boss) {
        tank.power = 'speed'
        this.beast = driver
      }
      this.drivers.push(driver)
      this.tanks.push(tank)
    }
    this.drop()
    this.drop()
  }

  // Teams start on opposite sides. Respawns search the entire maze for cover.
  private spawn(team?: Team) {
    let best = -Infinity,
      spawn = 0
    for (let i = 0; i < CELLS; i++) {
      const point = centers[i]
      if (!this.tick && ((team === 0 && point.x > WIDTH * 0.4) || (team === 1 && point.x < WIDTH * 0.6)))
        continue
      let score = 1000
      for (const other of this.drivers) {
        const t = other.tank
        if (!t.alive) continue
        const friendly = team !== undefined && team === other.team
        const distance = dist(point, t)
        if (distance < 3 * RADIUS) {
          score = -Infinity
          break
        }
        if (distance - 140 >= score) continue
        const exposed = !friendly && visible(point, t, this.walls, SHOT_RADIUS)
        score = Math.min(score, friendly ? 2 * distance : distance - (exposed ? 140 : 0))
      }
      score += this.random() * 125
      if (score > best) {
        best = score
        spawn = i
      }
    }
    const point = centers[spawn]
    const exits = this.neighbors[spawn]
    const exit = exits[Math.floor(this.random() * exits.length)]
    return { ...point, angle: bearing(point, centers[exit]) }
  }

  private drop() {
    const spots = centers.filter(
      (p) =>
        this.drivers.every((d) => !d.tank.alive || dist(p, d.tank) > 125) &&
        this.pickups.every((item) => dist(p, item) > 200),
    )
    if (!spots.length) return
    const spot = spots[Math.floor(this.random() * spots.length)]
    const kind = POWERS[Math.floor(this.random() * POWERS.length)]
    this.pickups.push({ ...spot, kind, id: ++this.serial })
  }

  remove(id: string) {
    this.drivers = this.drivers.filter((d) => d.tank.id !== id)
    this.tanks = this.tanks.filter((t) => t.id !== id)
    this.shots = this.shots.filter((s) => s.owner !== id)
  }

  get currentTick(): number {
    return this.tick
  }

  remainingReload(id: string): number {
    for (const driver of this.drivers) {
      if (driver.tank.id === id) return Math.max(0, driver.reload - this.tick)
    }
    return 0
  }

  // Live view for synchronous scoring. Use frame() to retain an independent snapshot.
  get currentTanks(): readonly Tank[] {
    return this.tanks
  }

  frame(): Frame {
    return {
      tick: this.tick,
      tanks: this.tanks.map((t) => ({ ...t })),
      shots: this.shots.map(({ id, owner, x, y, vx, vy }) => ({ id, owner, x, y, vx, vy })),
      pickups: this.pickups.map((p) => ({ ...p })),
    }
  }

  private waypoint(tank: Tank): Vec {
    const origin = cell(tank)
    const { order, prev } = (this.routes[origin] ??= routesFrom(origin, this.neighbors))
    let target = cell(this.enemies[0])
    for (let i = 1; i < this.enemies.length; i++) {
      const next = cell(this.enemies[i])
      if (order[next] < order[target]) target = next
    }
    for (let p = target; p !== origin; p = prev[p]) {
      if (visible(tank, centers[p], this.walls, RADIUS + 2)) return centers[p]
    }
    return centers[origin]
  }

  private hunt(driver: Driver): Input {
    if (this.tick % 3 !== 1 && this.beastCommand) return this.beastCommand
    const tank = driver.tank
    this.enemies.length = 0
    let nearest: Tank | undefined, target: Driver | undefined
    let closest = Infinity,
      closestVisible = Infinity
    for (const d of this.active) {
      if (d.team !== 0) continue
      this.enemies.push(d.tank)
      const distance = dist(tank, d.tank)
      if (distance < closest) {
        closest = distance
        nearest = d.tank
      }
      if (
        distance < closestVisible &&
        !d.tank.protected &&
        visible(tank, d.tank, this.walls, SHOT_RADIUS + 1)
      ) {
        closestVisible = distance
        target = d
      }
    }
    if (!nearest) return this.defend(driver, idleInput)
    const ready = driver.reload <= this.tick && tank.ammo > 0 && this.tick >= driver.aimAt
    const bounce =
      !target && ready && !nearest.protected && closest < 320 ? bank(tank, nearest, this.walls) : undefined
    const aim = target ? intercept(tank, target, this.walls) : (bounce ?? this.waypoint(tank))
    const distance = target ? closestVisible : closest
    const delta = bearing(tank, aim) - tank.angle
    const aligned = Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) < TURN / HZ
    const planned: Input = {
      ...idleInput,
      aim,
      up: !bounce && (!target || distance > 190),
      down: !!target && distance < 115,
      fire: ready && aligned && !!(target || bounce),
    }

    const input = this.defend(driver, planned)
    if (input.fire && tank.power !== 'shield' && target && distance < 295 && tank.ammo >= 3) {
      tank.power = 'spread'
      driver.powerEnd = this.tick + 15
    }
    return input
  }

  private defend(driver: Driver, planned: Input) {
    const tank = driver.tank
    if (this.tick >= driver.powerEnd || !tank.power) tank.power = 'speed'
    const required = this.shots.length * LOOKAHEAD * 2
    if (required > this.predictedPaths.length) {
      this.predictedPaths = new Float64Array(Math.max(required, this.tanks.length * MAX_SHOTS * LOOKAHEAD * 2))
    }
    const { input, danger } = evade(
      tank,
      planned,
      this.shots,
      this.collisionWalls,
      this.predictedPaths,
      this.tick,
    )
    if (danger && this.tick >= this.shieldReady) {
      tank.power = 'shield'
      driver.powerEnd = this.tick + 30
      this.shieldReady = this.tick + 12 * HZ
    }
    this.beastCommand = input
    return input
  }

  private autopilot(driver: Driver): Input {
    const { tank } = driver
    this.enemies.length = 0
    let target: Tank | undefined
    let closest = Infinity
    for (const other of this.active) {
      if (other === driver || (driver.team !== undefined && driver.team === other.team)) continue
      const enemy = other.tank
      this.enemies.push(enemy)
      if (Math.abs(tank.x - enemy.x) >= closest || Math.abs(tank.y - enemy.y) >= closest) continue
      const distance = dist(tank, enemy)
      if (distance < closest && visible(tank, enemy, this.walls, SHOT_RADIUS + 1)) {
        target = enemy
        closest = distance
      }
    }
    if (!this.enemies.length) return idleInput
    const goal = target ?? this.waypoint(tank)
    // Imperfect tracking and reaction time give a human a chance to dodge.
    const wobble = target ? 0.09 * Math.sin(driver.offset + this.tick / 21) : 0
    const error = bearing(tank, goal) + wobble - tank.angle
    const turn = Math.atan2(Math.sin(error), Math.cos(error))
    if (!target) driver.aimAt = this.tick + (this.beast && driver.team === 0 ? 9 : 20)
    const input = (driver.steering ??= idle())
    input.left = turn < -0.03
    input.right = turn > 0.03
    input.up = Math.abs(turn) < 0.55 && closest > 215
    input.down = false
    input.fire = !!target && this.tick >= driver.aimAt && Math.abs(turn) < 0.08
    // Dodge incoming shells that cross the projected hull, staying in the same steering model.
    for (const s of this.shots) {
      if (s.team !== undefined && s.team === driver.team && s.owner !== tank.id) continue
      const dx = tank.x - s.x,
        dy = tank.y - s.y
      const time = (dx * s.vx + dy * s.vy) / (SHELL * SHELL)
      if (time <= 0 || time > 0.42) continue
      const miss = (dx * s.vy - dy * s.vx) / SHELL
      if (Math.abs(miss) > RADIUS + SHOT_RADIUS || !visible(s, tank, this.walls, 0)) continue
      const lateral = Math.cos(tank.angle) * s.vy - Math.sin(tank.angle) * s.vx
      input.up = lateral * miss > 0
      input.down = !input.up
      break
    }
    return input
  }

  private shoot(driver: Driver) {
    const { tank } = driver
    if (driver.reload > this.tick || !tank.ammo) return
    if (tank.protected) tank.protected = false
    for (const delta of volley(tank)) {
      const angle = tank.angle + delta
      this.shots.push({
        x: tank.x,
        y: tank.y,
        id: ++this.serial,
        owner: tank.id,
        team: driver.team,
        born: this.tick,
        armed: false,
        vx: Math.cos(angle) * SHELL,
        vy: Math.sin(angle) * SHELL,
      })
      tank.ammo--
    }
    const botCooldown = this.beast && driver.team === 0 ? 26 : 52
    driver.reload =
      this.tick +
      (driver === this.beast ? 19 : driver.bot ? botCooldown + Math.floor(this.random() * 30) : PLAYER_RELOAD)
  }

  // Reuse this callback across all shots and ticks in an arena.
  private readonly hitTank = (shot: Projectile) => {
    for (let i = 0; i < this.active.length; i++) {
      const driver = this.active[i]
      const { tank } = driver
      const dx = shot.x - tank.x,
        dy = shot.y - tank.y
      if (dx * dx + dy * dy > (RADIUS + SHOT_RADIUS) ** 2) continue
      const self = shot.owner === tank.id
      if (!tank.alive || (self && !shot.armed)) continue
      if (!self && shot.team !== undefined && shot.team === driver.team) continue
      if (tank.protected) return true
      if (tank.power === 'shield') tank.power = null
      else {
        tank.alive = false
        this.knockout = true
        tank.power = null
        driver.respawn = this.tick + 2 * HZ
        if (!self) this.kills.push(shot.owner)
      }
      return true
    }
    return false
  }

  private advance(shot: Projectile) {
    const age = this.tick - shot.born
    return age < SHELL_LIFETIME && projectileStep(shot, this.collisionWalls, age === 0, this.hitTank)
  }

  private respawnTanks() {
    for (const d of this.drivers) {
      if (d === this.beast) continue
      if (!d.tank.alive && this.tick >= d.respawn) {
        Object.assign(d.tank, this.spawn(d.team), { alive: true, protected: true })
        d.aimAt = this.tick + 30
      }
      if (d.tank.protected && this.tick >= d.respawn + 75) d.tank.protected = false
    }
  }

  step(inputs: Map<string, Input>): string[] {
    this.tick++
    this.collisionWalls.sync(this.walls)
    this.kills = []
    this.knockout = false
    if (this.respawn) this.respawnTanks()
    if (this.tick % (HZ * 5) === 0 && this.pickups.length < 4) this.drop()
    const { active, commands } = this
    active.length = 0
    for (const d of this.drivers) if (d.tank.alive) active.push(d)
    for (let i = 0; i < active.length; i++) {
      const d = active[i]
      commands[i] =
        d === this.beast ? this.hunt(d) : d.bot ? this.autopilot(d) : (inputs.get(d.tank.id) ?? idleInput)
    }
    for (let i = 0; i < active.length; i++) {
      const d = active[i],
        t = d.tank
      if (d !== this.beast && this.tick >= d.powerEnd) t.power = null
      const x = t.x,
        y = t.y
      move(t, commands[i], this.collisionWalls)
      if (this.beast) {
        const velocity = (d.velocity ??= { x: 0, y: 0 })
        velocity.x = (t.x - x) * HZ
        velocity.y = (t.y - y) * HZ
      }
    }
    // Most contacts settle in one or two passes. In a line pressed against a
    // wall, propagate corrections down the line before tracing any muzzles.
    for (let pass = 0; pass < 128; pass++) {
      let contact = false
      for (let i = 0; i < active.length; i++) {
        const a = active[i].tank
        for (let j = i + 1; j < active.length; j++) {
          const b = active[j].tank
          const dx = b.x - a.x,
            dy = b.y - a.y
          if (dx * dx + dy * dy >= (2 * RADIUS - 0.0001) ** 2) continue
          contact = true
          const distance = Math.hypot(dx, dy)
          if (!distance) {
            a.x -= RADIUS
            b.x += RADIUS
            resolveWalls(a, RADIUS, this.collisionWalls)
            resolveWalls(b, RADIUS, this.collisionWalls)
            continue
          }
          // Over-relax persistent contacts to converge faster in dense groups.
          const scale = (RADIUS / distance - 0.5) * (pass < 3 ? 1 : 1.8)
          a.x -= dx * scale
          a.y -= dy * scale
          b.x += dx * scale
          b.y += dy * scale
          resolveWalls(a, RADIUS, this.collisionWalls)
          resolveWalls(b, RADIUS, this.collisionWalls)
        }
      }
      if (!contact) break
    }
    for (let i = 0; i < active.length; i++) {
      const d = active[i],
        t = d.tank
      if (d !== this.beast) {
        for (let j = 0; j < this.pickups.length; j++) {
          const item = this.pickups[j]
          const reach = PICKUP_RADIUS + RADIUS
          if (Math.abs(item.x - t.x) >= reach || Math.abs(item.y - t.y) >= reach || dist(item, t) >= reach)
            continue
          t.power = item.kind
          this.pickups.splice(j, 1)
          d.powerEnd = this.tick + 8 * HZ
          break
        }
      }
      if (commands[i].fire) this.shoot(d)
    }
    let survivors = 0
    for (const shot of this.shots) {
      if (this.advance(shot)) this.shots[survivors++] = shot
      else {
        for (const tank of this.tanks) {
          if (tank.id !== shot.owner) continue
          tank.ammo++
          break
        }
      }
    }
    this.shots.length = survivors
    return this.kills
  }
}
