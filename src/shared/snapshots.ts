import type { Frame, Pickup, Power, Shot, Tank } from './protocol.js'

// Snapshots carry exact JS numbers. A prediction is a compression shortcut only:
// if the server's actual value differs by even one bit, send the original double.
// Decoding stays exact. The local player's visual prediction is a separate pass.
export const STREAM = 1
export type SnapshotKind = 'boundary' | 'knockout' | 'keyframe' | 'delta'

// Knockouts and round boundaries must reach busy transports too. Regular
// movement is sent every other tick, with a fresh baseline every five seconds.
export function snapshotKind(tick: number, knockout: boolean): SnapshotKind | undefined {
  if (tick % 300 === 0) return knockout ? 'boundary' : 'keyframe'
  if (knockout) return 'knockout'
  if (tick % 2 === 0) return 'delta'
}

export function resetsHistory(kind: SnapshotKind) {
  return kind === 'boundary' || kind === 'keyframe'
}

const powers: (Power | null)[] = [null, 'shield', 'spread', 'speed']
const BASE = 1,
  HISTORY = 2,
  PICKUPS = 4,
  RECEIPT = 8,
  EARLIER_VOLLEYS = 16,
  ONE_TICK = 32
const SAME = 0,
  LINEAR = 1,
  RAW = 2,
  STATUS = 64

class Writer {
  // At most 11 tanks, 55 shells and 4 pickups. Only the used prefix leaves this buffer.
  bytes = new Uint8Array(4096)
  view = new DataView(this.bytes.buffer)
  pos = 0
  u8(n: number) {
    this.view.setUint8(this.pos++, n)
  }
  u16(n: number) {
    this.view.setUint16(this.pos, n, true)
    this.pos += 2
  }
  number(n: number) {
    this.view.setFloat64(this.pos, n, true)
    this.pos += 8
  }
  id(s: string) {
    // Server-generated tank IDs are short ASCII strings.
    this.u8(s.length)
    for (let i = 0; i < s.length; ++i) this.u8(s.charCodeAt(i))
  }
}

class Reader {
  view: DataView
  pos = 0
  constructor(bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
  u8() {
    return this.view.getUint8(this.pos++)
  }
  u16() {
    const n = this.view.getUint16(this.pos, true)
    this.pos += 2
    return n
  }
  number() {
    const n = this.view.getFloat64(this.pos, true)
    this.pos += 8
    return n
  }
  id() {
    let s = ''
    const length = this.u8()
    for (let i = 0; i < length; i++) s += String.fromCharCode(this.u8())
    return s
  }
}

function axisMode(value: number, last?: number, prior?: number) {
  if (Object.is(value, last)) return SAME
  if (prior !== undefined && last !== undefined && Object.is(value, last + (last - prior))) return LINEAR
  return RAW
}

function readAxis(r: Reader, mode: number, last?: number, prior?: number) {
  switch (mode & 3) {
    case SAME:
      return last!
    case LINEAR:
      return last! + (last! - prior!)
    case RAW:
      return r.number()
    default:
      throw Error('Invalid position mode')
  }
}

function status(t: Tank) {
  return (
    t.ammo |
    (powers.indexOf(t.power) << 3) |
    (t.alive ? 32 : 0) |
    (t.protected === undefined ? 0 : t.protected ? 128 : 64)
  )
}

function writeTank(w: Writer, t: Tank, last?: Tank, prior?: Tank) {
  const x = axisMode(t.x, last?.x, prior?.x)
  const y = axisMode(t.y, last?.y, prior?.y)
  const a = axisMode(t.angle, last?.angle, prior?.angle)
  let flags = x | (y << 2) | (a << 4)
  const state = status(t)
  if (!last || state !== status(last)) flags |= STATUS
  if (!flags) return false
  if (!last) w.id(t.id)
  w.u8(flags)
  if (x === RAW) w.number(t.x)
  if (y === RAW) w.number(t.y)
  if (a === RAW) w.number(t.angle)
  if (flags & STATUS) w.u8(state)
  return true
}

function readTank(r: Reader, last?: Tank, prior?: Tank): Tank {
  const id = last?.id ?? r.id()
  const flags = r.u8()
  const x = readAxis(r, flags, last?.x, prior?.x)
  const y = readAxis(r, flags >> 2, last?.y, prior?.y)
  const angle = readAxis(r, flags >> 4, last?.angle, prior?.angle)
  const state = flags & STATUS ? r.u8() : status(last!)
  const t: Tank = { id, x, y, angle, ammo: state & 7, alive: !!(state & 32), power: powers[(state >> 3) & 3] }
  if (state & 192) t.protected = !!(state & 128)
  // Older stream v1 servers included two extra bytes for the Beast.
  if (flags & 128) r.pos += 2
  return t
}

// A knockout can split a normal two-tick interval into two adjacent updates.
// Preserve the exact addition order of the two substeps per tick.
function travel(x: number, v: number, single: boolean) {
  const d = v * (1 / 120)
  return single ? x + d + d : x + d + d + d + d
}

// Shots are ordered by increasing ID. Describe exceptions to the old shots
// (removals, bounces), then append any newly created shots in order.
function writeShots(w: Writer, frame: Frame, old: Shot[], single: boolean) {
  const countOffset = w.pos
  w.u8(0)
  let next = 0,
    changes = 0
  for (let i = 0; i < old.length; i++) {
    const p = old[i],
      s = frame.shots[next]
    if (!s || p.id !== s.id) {
      w.u8(i)
      w.u8(0)
      changes++
      continue
    }
    next++
    const flags =
      (!Object.is(s.x, travel(p.x, p.vx, single)) ? 1 : 0) |
      (!Object.is(s.y, travel(p.y, p.vy, single)) ? 2 : 0) |
      (!Object.is(s.vx, p.vx) ? 4 : 0) |
      (!Object.is(s.vy, p.vy) ? 8 : 0)
    if (!flags) continue
    changes++
    w.u8(i)
    w.u8(flags)
    if (flags & 1) w.number(s.x)
    if (flags & 2) w.number(s.y)
    if (flags & 4) w.number(s.vx)
    if (flags & 8) w.number(s.vy)
  }
  w.bytes[countOffset] = changes
  w.u8(frame.shots.length - next)
  for (; next < frame.shots.length; next++) {
    const s = frame.shots[next]
    w.u16(s.id)
    w.u8(frame.tanks.findIndex((t) => t.id === s.owner))
    w.number(s.x)
    w.number(s.y)
    w.number(s.vx)
    w.number(s.vy)
  }
}

function readShots(r: Reader, tanks: Tank[], old: Shot[], single: boolean) {
  const shots: Shot[] = []
  let changes = r.u8()
  let changed = changes ? r.u8() : -1
  for (let i = 0; i < old.length; i++) {
    const p = old[i]
    let mask = 0
    if (changed === i) {
      mask = r.u8()
      // Read the next index after the optional replacement fields below.
      if (!mask) {
        changed = --changes ? r.u8() : -1
        continue
      }
    }
    shots.push({
      id: p.id,
      owner: p.owner,
      x: mask & 1 ? r.number() : travel(p.x, p.vx, single),
      y: mask & 2 ? r.number() : travel(p.y, p.vy, single),
      vx: mask & 4 ? r.number() : p.vx,
      vy: mask & 8 ? r.number() : p.vy,
    })
    if (mask) changed = --changes ? r.u8() : -1
  }
  const added = r.u8()
  for (let i = 0; i < added; i++) {
    shots.push({
      id: r.u16(),
      owner: tanks[r.u8()].id,
      x: r.number(),
      y: r.number(),
      vx: r.number(),
      vy: r.number(),
    })
  }
  return shots
}

function samePickups(a: Pickup[], b: Pickup[]) {
  return (
    a.length === b.length &&
    a.every((p, i) => p.id === b[i].id && p.kind === b[i].kind && p.x === b[i].x && p.y === b[i].y)
  )
}

function follows(frame: Frame, previous: Frame, ticks = 2) {
  return (
    previous.tick + ticks === frame.tick &&
    previous.tanks.length === frame.tanks.length &&
    previous.tanks.every((t, i) => t.id === frame.tanks[i].id)
  )
}

export class SnapshotEncoder {
  private w = new Writer()
  encode(frame: Frame, last?: Frame, prior?: Frame) {
    if (last && !follows(frame, last) && !follows(frame, last, 1)) last = undefined
    const single = last?.tick === frame.tick - 1
    if (!last || single || (prior && !follows(last, prior))) prior = undefined
    const pickups = !last || !samePickups(frame.pickups, last.pickups)
    const w = this.w
    w.pos = 0
    w.u16(frame.tick)
    w.u8((last ? BASE : 0) | (prior ? HISTORY : 0) | (pickups ? PICKUPS : 0) | (single ? ONE_TICK : 0))
    if (!last) w.u8(frame.tanks.length)
    const maskOffset = w.pos
    w.u16(0)
    let mask = 0
    for (let i = 0; i < frame.tanks.length; i++) {
      if (writeTank(w, frame.tanks[i], last?.tanks[i], prior?.tanks[i])) mask |= 1 << i
    }
    w.view.setUint16(maskOffset, mask, true)
    writeShots(w, frame, last?.shots ?? [], single)
    if (pickups) {
      w.u8(frame.pickups.length)
      for (const p of frame.pickups) {
        w.u16(p.id)
        w.u8(powers.indexOf(p.kind))
        w.u16(p.x)
        w.u16(p.y)
      }
    }
    return w.bytes.slice(0, w.pos)
  }
}

// The frame body is encoded once per history depth. Never edit the shared
// packet, even after emit, since Socket.IO may still be writing it.
export function withReceipt(packet: Uint8Array, ack: number, reload: number, earlier?: Frame['earlierVolleys']) {
  const length = packet.byteLength
  const result = new Uint8Array(length + 3 + 4 * (earlier?.length ?? 0))
  result.set(packet)
  result[2] |= RECEIPT
  result[length] = ack
  result[length + 1] = ack >>> 8
  result[length + 2] = reload
  if (earlier?.length) {
    result[2] |= EARLIER_VOLLEYS
    const view = new DataView(result.buffer)
    let offset = length + 3
    for (const volley of earlier) {
      view.setUint16(offset, volley.tick, true)
      view.setUint16(offset + 2, volley.lastId, true)
      offset += 4
    }
  }
  return result
}

export class SnapshotDecoder {
  private last?: Frame
  private prior?: Frame
  decode(bytes: Uint8Array): Frame {
    const r = new Reader(bytes)
    const tick = r.u16(),
      flags = r.u8()
    const last = flags & BASE ? this.last : undefined
    const prior = flags & HISTORY ? this.prior : undefined
    const single = !!(flags & ONE_TICK)
    if (
      (flags & BASE && last?.tick !== tick - (single ? 1 : 2)) ||
      (flags & HISTORY && prior?.tick !== tick - 4)
    )
      throw Error('Snapshot out of sequence')
    const count = last?.tanks.length ?? r.u8()
    const mask = r.u16()
    const tanks: Tank[] = new Array(count)
    for (let i = 0; i < count; i++) {
      tanks[i] = mask & (1 << i) ? readTank(r, last?.tanks[i], prior?.tanks[i]) : last!.tanks[i]
    }
    const shots = readShots(r, tanks, last?.shots ?? [], single)
    let pickups: Pickup[]
    if (flags & PICKUPS) {
      pickups = []
      const n = r.u8()
      for (let i = 0; i < n; i++) pickups.push({ id: r.u16(), kind: powers[r.u8()]!, x: r.u16(), y: r.u16() })
    } else pickups = last!.pickups
    const frame: Frame = { tick, tanks, shots, pickups }
    if (flags & RECEIPT) {
      frame.ack = r.u16()
      frame.reload = r.u8()
      if (flags & EARLIER_VOLLEYS) {
        frame.earlierVolleys = []
        do {
          frame.earlierVolleys.push({ tick: r.u16(), lastId: r.u16() })
        } while (r.pos < bytes.byteLength)
      }
    }
    if (r.pos !== bytes.byteLength) throw Error('Unexpected snapshot size')
    this.prior = last
    return (this.last = frame)
  }
}
