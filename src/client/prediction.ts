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
  volley,
} from '../shared/simulation.js'

const interval = 1000 / HZ
const maxLead = 24 // Limit work and speculative motion during a network stall.
type Command = { input: Input; at: number }
type Flight = Shot & { contact?: string }
type Shell = Flight & { armed: boolean; born: number; sampleAt: number; display?: Flight }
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
  private held = idle()
  private sequence = 0
  private base?: Sample
  private readonly launches = new Map<number, number>()
  private readonly allies = new Set<string>()
  private correction = { x: 0, y: 0, angle: 0 }
  private fired = -Infinity
  fireTime = -Infinity

  constructor(private readonly fireSound: () => void = () => {}) {}

  reset() {
    this.pending.length = 0
    this.held = idle()
    this.base = undefined
    this.launches.clear()
    this.fired = this.fireTime = -Infinity
    this.correction = { x: 0, y: 0, angle: 0 }
  }

  command(input: Input, time: number, countdown = false) {
    this.sequence = (this.sequence % 65535) + 1
    // The controller reuses its key state. Keep an immutable copy per transition.
    const sent = { ...input, seq: this.sequence }
    if (input.aim) sent.aim = { ...input.aim }
    if (countdown) this.pending.length = 0
    if (this.pending.length >= 128) this.pending.shift()
    this.pending.push({ input: sent, at: time })
    return sent
  }

  receive(frame: Frame, id: string, room: Room, time: number, ping: number) {
    const tank = frame.tanks.find((t) => t.id === id)
    if (!tank || frame.ack === undefined || room.phase !== 'playing') return this.reset()
    const last = this.base
    const continuous =
      last &&
      last.tank.id === id &&
      frame.tick >= last.frame.tick &&
      frame.tick - last.frame.tick < maxLead &&
      time - last.received < 400
    const before = continuous && last.tank.alive && tank.alive ? this.replay(last, time) : undefined
    const ack = this.pending.findIndex((c) => c.input.seq === frame.ack)
    if (ack >= 0) {
      this.held = this.pending[ack].input
      this.pending.splice(0, ack + 1)
    }

    // Advance the simulation clock by actual server ticks. Ease toward measured
    // RTT so packet jitter doesn't translate into a twitch on every update.
    const target = time - Math.min(ping, (maxLead - 3) * interval)
    let start = target
    if (continuous) {
      const next = last.start + (frame.tick - last.frame.tick) * interval
      start = next + Math.max(-2, Math.min(2, (target - next) * 0.12))
    } else {
      this.walls.sync(room.walls)
      this.allies.clear()
      if (room.mode !== 'ffa') {
        const team = room.players.find((p) => p.id === id)?.team
        for (const p of room.players) if (p.team === team && p.id !== id) this.allies.add(p.id)
      }
    }
    // A newly confirmed volley has the same launch tick as its reload timer.
    // Carry that age across packets; speculative shot IDs are only draw-order
    // placeholders and can change when other shots disappear.
    if (!continuous) this.launches.clear()
    for (const key of this.launches.keys()) {
      if (!frame.shots.some((s) => s.id === key)) this.launches.delete(key)
    }
    const launched = frame.tick + (frame.reload ?? 0) - PLAYER_RELOAD
    for (const s of frame.shots) {
      if (s.owner !== id || this.launches.has(s.id)) continue
      // On reconnect the same snapshot may contain multiple older volleys.
      // With no observed launch, keep those shots close to server time.
      const fresh = continuous && frame.reload && launched > last.frame.tick
      this.launches.set(s.id, fresh ? launched : -Infinity)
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
    if (continuous && frame.reload && frame.reload > (last.frame.reload ?? 0)) {
      this.fire(frame.tick + frame.reload - PLAYER_RELOAD, time)
    }
  }

  private fire(tick: number, time: number) {
    // Replaying a held trigger or confirming a volley must not kick twice.
    if (tick - this.fired < PLAYER_RELOAD / 2) return
    this.fired = tick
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
    let command = this.held,
      cursor = 0,
      ready = frame.reload ?? 0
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
      let tap = false
      while (cursor < this.pending.length && this.pending[cursor].at <= at) {
        const next = this.pending[cursor++].input
        if (next.fire && !command.fire) tap = true
        command = next
      }
      const x = tank.x,
        y = tank.y,
        angle = tank.angle
      if (command.aim || command.up || command.down || command.left || command.right) {
        move(tank, command, this.walls)
        if (command.up || command.down) this.separate(tank, frame.tanks)
      }
      if (shells) {
        if ((command.fire || tap) && i >= ready && tank.ammo) {
          this.fire(frame.tick + i, time)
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
    if (!base?.tank.alive || base.frame.tick !== interpolated.tick) return interpolated
    const id = base.tank.id
    const shells: Shell[] = []
    const tank = this.replay(base, time, shells)
    const tanks = interpolated.tanks.slice()
    const index = tanks.findIndex((t) => t.id === id)
    if (index < 0) return interpolated
    tanks[index] = tank
    if (!shells.length) return { ...interpolated, tanks }
    // Existing shells retain their server IDs and order. Only unconfirmed
    // shots are appended, so the effect renderer can still scan linearly.
    const shots = interpolated.shots.slice()
    let local = 0
    for (let i = 0; i < shots.length; i++) if (shots[i].owner === id) shots[i] = shells[local++]
    for (; local < shells.length; local++) shots.push(shells[local])
    return { ...interpolated, tanks, shots }
  }
}
