import {
  idle,
  RADIUS,
  SHOT_RADIUS,
  type Frame,
  type Input,
  type Room,
  type Shot,
  type Tank,
} from '../shared/protocol.js'
import {
  CollisionWalls,
  HZ,
  move,
  PLAYER_RELOAD,
  projectileStep,
  resolveWalls,
  SHELL,
  SHELL_LIFETIME,
  volley,
} from '../shared/simulation.js'

const interval = 1000 / HZ
const maxLead = 24 // Limit work and speculative motion during a network stall.
type Trigger = { previews: number }
type Command = { input: Input; at: number; trigger?: Trigger }
const released: Command = { input: idle(), at: -Infinity }
type Flight = Shot & { contact?: string }
type Shell = Flight & { armed: boolean; born: number; sampleAt: number; display?: Flight; expired?: boolean }
type Sample = { frame: Frame; tank: Tank; start: number; received: number; lag: number }

// Keep the simulator on the input timeline. The renderer samples the same path
// slightly earlier so the shot and the remote tanks converge on the same clock.
export function visibleShot(shot: Shot & { display?: Flight }): Flight {
  return shot.display ?? shot
}

function shell(shot: Shot, born: number, elapsed: number, lag: number): Shell {
  // Show the muzzle immediately. Recover up to one fifth of the elapsed flight
  // time, retaining a small lead between packets. Never change velocity or
  // reconstruct a bounce by drawing a straight line across a wall.
  const offset = Math.min(Math.max(0, lag - 1.5), Math.max(0, elapsed - born) * 0.2)
  return { ...shot, armed: born <= 0, born, sampleAt: Math.max(0, elapsed - offset) }
}

// A server snapshot describes our inputs roughly one round trip ago. Re-run just
// this player's unconfirmed controls from that snapshot, never the game rules
// for kills, pickups or scores. The codec's frames must stay completely intact.
export class Prediction {
  private readonly walls = new CollisionWalls()
  private readonly pending: Command[] = []
  private held = released
  private sequence = 0
  private base?: Sample
  private readonly launches = new Map<number, number>()
  private readonly allies = new Set<string>()
  private correction = { x: 0, y: 0, angle: 0 }
  fireTime = -Infinity

  constructor(private readonly fireSound: () => void = () => {}) {}

  reset() {
    this.pending.length = 0
    this.held = released
    this.base = undefined
    this.launches.clear()
    this.fireTime = -Infinity
    this.correction = { x: 0, y: 0, angle: 0 }
  }

  command(input: Input, time: number, countdown = false) {
    this.sequence = (this.sequence % 65535) + 1
    // The controller reuses its key state. Keep an immutable copy per transition.
    const sent = { ...input, seq: this.sequence }
    if (input.aim) sent.aim = { ...input.aim }
    const previous = this.pending.at(-1) ?? this.held
    if (countdown && !sent.fire && previous.trigger) {
      // Cancel completed taps only. Driving and aim are already in flight and
      // need to replay up to the tick when the release reaches the server.
      for (const c of this.pending) c.trigger = undefined
    }
    const trigger = sent.fire ? (previous.trigger ?? { previews: 0 }) : undefined
    if (this.pending.length >= 128) this.pending.shift()
    this.pending.push({ input: sent, at: time, trigger })
    return sent
  }

  receive(frame: Frame, id: string, room: Room, time: number, ping: number) {
    const tank = frame.tanks.find((t) => t.id === id)
    // The room event resets prediction at each round boundary. Roster
    // refreshes during the same countdown must keep queued controls.
    if (room.phase === 'countdown' && !this.base && tank && frame.ack !== undefined) return
    if (!tank || frame.ack === undefined || room.phase !== 'playing') return this.reset()
    const last = this.base
    // Smooth jitter on the simulation clock, but rebase after a stall. A burst
    // of queued frames can otherwise push the next start ahead of local input.
    const sameRound = last && last.tank.id === id && frame.tick >= last.frame.tick
    const target = time - Math.min(ping, (maxLead - 3) * interval)
    const next = sameRound ? last.start + (frame.tick - last.frame.tick) * interval : target
    const adjusted = next + Math.max(-2, Math.min(2, (target - next) * 0.12))
    const timely = sameRound && frame.tick - last.frame.tick < maxLead && time - last.received < 400
    const continuous = timely && adjusted <= time && time - adjusted < maxLead * interval
    const start = continuous ? adjusted : target
    const before = continuous && last.tank.alive && tank.alive ? this.replay(last, time) : undefined
    const ack = this.pending.findIndex((c) => c.input.seq === frame.ack)
    const launched = frame.tick + (frame.reload ?? 0) - PLAYER_RELOAD
    // The server's launch receipts stay authoritative across clock resets.
    const fresh = sameRound && frame.reload && launched > last.frame.tick
    const earlier = sameRound ? frame.earlierVolleys?.filter((v) => v.tick > last.frame.tick) : undefined
    const confirmed = (earlier?.length ?? 0) + (fresh ? 1 : 0)
    for (let i = 0; i < confirmed; i++) {
      // A receipt can cover both edges of a tap, or several heartbeats.
      // Retire one preview from the acknowledged press, even if its estimated
      // launch tick drifted while the command was in flight.
      const preview = this.held.trigger?.previews
        ? this.held.trigger
        : this.pending.find((c, index) => index <= ack && c.trigger?.previews)?.trigger
      if (!preview) {
        // A timely receipt can beat the first draw even when a small clock
        // adjustment was needed. Never stack stale sounds after a stall.
        if (timely) this.fire(time)
        break
      }
      preview.previews--
    }
    if (ack >= 0) {
      this.held = this.pending[ack]
      this.pending.splice(0, ack + 1)
    }
    if ((!sameRound || !tank.alive) && this.held.trigger) this.held.trigger.previews = 0
    if (!sameRound) {
      this.launches.clear()
      this.walls.sync(room.walls)
      this.allies.clear()
      if (room.mode !== 'ffa') {
        const team = room.players.find((p) => p.id === id)?.team
        for (const p of room.players) if (p.team === team && p.id !== id) this.allies.add(p.id)
      }
    }
    // A stall resets the interpolation clock, but surviving server IDs keep
    // their launch ticks. Speculative IDs never enter this map.
    for (const key of this.launches.keys()) {
      if (!frame.shots.some((s) => s.id === key)) this.launches.delete(key)
    }
    for (const s of frame.shots) {
      if (s.owner !== id || this.launches.has(s.id)) continue
      // On reconnect the same snapshot may contain multiple older volleys.
      // With no observed launch, keep those shots close to server time.
      const born = earlier?.find((v) => s.id <= v.lastId)?.tick ?? (fresh ? launched : -Infinity)
      this.launches.set(s.id, born)
    }
    const rtt = (time - target) / interval
    const lag = continuous ? last.lag + Math.max(-0.15, Math.min(0.15, rtt - last.lag)) : rtt
    this.base = { frame, tank, start, received: time, lag }
    const error = this.correction
    error.x = error.y = error.angle = 0
    if (before) {
      const after = this.replay(this.base, time)
      // Smooth small corrections over a few draws. Never slide across a respawn.
      if (
        Math.hypot(before.x - after.x, before.y - after.y) < 2 * RADIUS &&
        Math.abs(before.angle - after.angle) < 1
      ) {
        error.x = before.x - after.x
        error.y = before.y - after.y
        error.angle = before.angle - after.angle
      }
    }
  }

  private fire(time: number) {
    this.fireTime = time
    this.fireSound()
  }

  private separate(tank: Tank, others: Tank[]) {
    for (const other of others) {
      if (!other.alive || other.id === tank.id) continue
      const dx = tank.x - other.x,
        dy = tank.y - other.y
      if (dx * dx + dy * dy >= 4 * RADIUS * RADIUS) continue
      const d = Math.hypot(dx, dy)
      if (!d) continue
      tank.x += dx * ((2 * RADIUS) / d - 1)
      tank.y += dy * ((2 * RADIUS) / d - 1)
      resolveWalls(tank, RADIUS, this.walls)
    }
  }

  private replay(base: Sample, time: number, shells?: Shell[]) {
    const { frame, start } = base
    const tank = { ...base.tank }
    // Apply the prediction cap to physics only. If a packet is late, the
    // delayed display can keep advancing through the path already simulated.
    const clock = Math.max(0, (time - start) / interval)
    const elapsed = Math.min(maxLead, clock)
    if (shells) {
      for (const s of frame.shots) {
        if (s.owner !== tank.id) continue
        const shot = shell(s, (this.launches.get(s.id) ?? -Infinity) - frame.tick, clock, base.lag)
        if (shot.sampleAt <= 1e-8) shot.display = s
        shells.push(shot)
      }
    }
    // A knockout stops the driver, but shells already in flight keep their timeline.
    let current = tank.alive ? this.held : released,
      cursor = tank.alive ? 0 : this.pending.length,
      ready = frame.reload ?? 0
    let lastTrigger: Trigger | undefined
    let volleys = 0
    // Stop the preview at potential impacts. Only a server frame can remove
    // another tank, absorb a shield hit or give the player their ammo back.
    const impact = (shot: Shell) => {
      for (const original of frame.tanks) {
        const self = original.id === tank.id
        const other = self ? tank : original
        if (!other.alive || (self ? !shot.armed : this.allies.has(other.id))) continue
        if ((shot.x - other.x) ** 2 + (shot.y - other.y) ** 2 <= (RADIUS + SHOT_RADIUS) ** 2) {
          shot.contact = other.id
          return true
        }
      }
      return false
    }
    // Round off clock conversion noise at exact tick boundaries. Simulating
    // an extra near-zero step could start a volley or reflect a shell early.
    const steps = Math.ceil(elapsed - 1e-8)
    for (let i = 1; i <= steps; i++) {
      const at = Math.min(time, start + i * interval)
      let tap: Trigger | undefined
      while (cursor < this.pending.length && this.pending[cursor].at <= at) {
        const next = this.pending[cursor++]
        if (next.trigger && !current.trigger) tap = next.trigger
        current = next
      }
      const command = current.input
      const x = tank.x,
        y = tank.y,
        angle = tank.angle
      if (command.aim || command.up || command.down || command.left || command.right) {
        move(tank, command, this.walls)
        if (command.up || command.down) this.separate(tank, frame.tanks)
      }
      if (shells) {
        const trigger = current.trigger ?? tap
        if (trigger && i >= ready && tank.ammo) {
          // Replays can move the same launch to another tick. Count volleys
          // within a press so holding fire still cues each successive reload.
          if (lastTrigger !== trigger) {
            lastTrigger = trigger
            volleys = 0
          }
          if (++volleys > trigger.previews) {
            trigger.previews = volleys
            this.fire(time)
          }
          ready = i + PLAYER_RELOAD
          tank.protected = false
          for (const delta of volley(tank)) {
            const a = tank.angle + delta
            // Speculative IDs sort after all server IDs and never go on the wire.
            const pellet = {
              id: 65536 + shells.length,
              owner: tank.id,
              x: tank.x,
              y: tank.y,
              vx: Math.cos(a) * SHELL,
              vy: Math.sin(a) * SHELL,
            }
            shells.push(shell(pellet, i, clock, base.lag))
            tank.ammo--
          }
        }
        for (const s of shells) {
          if (s.contact) continue
          if (s.born !== -Infinity && i - s.born >= SHELL_LIFETIME) {
            // The display can still be sampling a position before expiry.
            s.expired = s.sampleAt + 1e-8 >= s.born + SHELL_LIFETIME
            continue
          }
          const sx = s.x,
            sy = s.y
          projectileStep(s, this.walls, s.born === i, impact)
          if (!s.display && s.sampleAt < elapsed && i + 1e-8 >= s.sampleAt && !s.contact && s.born !== i) {
            const fraction = Math.min(1, s.sampleAt - (i - 1))
            s.display = {
              id: s.id,
              owner: s.owner,
              vx: s.vx,
              vy: s.vy,
              x: sx + (s.x - sx) * fraction,
              y: sy + (s.y - sy) * fraction,
            }
          }
          if (i > elapsed && s.born !== i) {
            s.x += (sx - s.x) * (i - elapsed)
            s.y += (sy - s.y) * (i - elapsed)
          }
        }
      }
      if (i > elapsed) {
        tank.x += (x - tank.x) * (i - elapsed)
        tank.y += (y - tank.y) * (i - elapsed)
        tank.angle += (angle - tank.angle) * (i - elapsed)
      }
    }
    const fade = Math.exp(-Math.max(0, time - base.received) / 48)
    tank.x += this.correction.x * fade
    tank.y += this.correction.y * fade
    tank.angle += this.correction.angle * fade
    resolveWalls(tank, RADIUS, this.walls)
    return tank
  }

  draw(interpolated: Frame, time: number): Frame {
    const base = this.base
    if (!base || base.frame.tick !== interpolated.tick) return interpolated
    const id = base.tank.id
    if (!base.tank.alive && !base.frame.shots.some((s) => s.owner === id)) return interpolated
    const shells: Shell[] = []
    const tank = this.replay(base, time, shells)
    const tanks = interpolated.tanks.slice()
    const index = tanks.findIndex((t) => t.id === id)
    if (index < 0) return interpolated
    if (tank.alive) tanks[index] = tank
    if (!shells.length) return { ...interpolated, tanks }
    // Existing shells retain their server IDs and order. Only unconfirmed
    // shots are appended, so the effect renderer can still scan linearly.
    const shots: Shot[] = []
    let local = 0
    for (const s of interpolated.shots) {
      if (s.owner !== id) shots.push(s)
      else {
        const predicted = shells[local++]
        if (!predicted.expired) shots.push(predicted)
      }
    }
    for (; local < shells.length; local++) shots.push(shells[local])
    return { ...interpolated, tanks, shots }
  }
}
