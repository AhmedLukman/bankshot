import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { Simulation } from '../src/shared/simulation.js'
import type { Frame } from '../src/shared/protocol.js'
import {
  resetsHistory,
  SnapshotEncoder,
  SnapshotDecoder,
  snapshotKind,
  withReceipt,
} from '../src/shared/snapshots.js'

const seeds = [1, 2, 3, 4, 5]
const seconds = 30
const noKeys = new Map()
const legacy = (f: Frame) => '42' + JSON.stringify(['frame', f])
// WebSocket server frames are unmasked. Engine.IO sends binary data as-is.
const onWire = (n: number) => n + (n < 126 ? 2 : n <= 65535 ? 4 : 10)
type Broadcast = { frame: Frame; reset: boolean }

function replay(players: number) {
  const roster = Array.from({ length: players }, (_, i) => ({ id: 'player0' + i, bot: true }))
  const frames: Broadcast[] = []
  for (const seed of seeds) {
    // The AI supplies repeatable movement and shots for each player slot.
    const sim = new Simulation(roster, seed, true)
    frames.push({ frame: sim.frame(), reset: true })
    for (let tick = 1; tick <= seconds * 60; tick++) {
      sim.step(noKeys)
      const kind = snapshotKind(sim.currentTick, sim.knockout)
      if (kind) frames.push({ frame: sim.frame(), reset: resetsHistory(kind) })
    }
  }
  return frames
}

function encode(frames: Broadcast[], verify?: SnapshotDecoder) {
  const encoder = new SnapshotEncoder()
  let last: Frame | undefined,
    prior: Frame | undefined,
    bytes = 0
  for (const { frame: f, reset } of frames) {
    if (reset) last = prior = undefined
    // One recipient, including the fixed-width input receipt on the current client.
    const packet = withReceipt(encoder.encode(f, last, prior), f.tick, 0)
    bytes += onWire(packet.length)
    if (verify) assert.deepStrictEqual(verify.decode(packet), { ...f, ack: f.tick, reload: 0 })
    prior = last
    last = f
  }
  return bytes
}

function jsonBytes(frames: Broadcast[]) {
  let bytes = 0
  for (const { frame } of frames) bytes += onWire(Buffer.byteLength(legacy(frame)))
  return bytes
}

// Warm up twice and alternate the order to reduce timing bias.
function timing(frames: Broadcast[]) {
  const samples: number[][] = [[], []]
  const jobs = [() => jsonBytes(frames), () => encode(frames)]
  for (let run = 0; run < 9; run++) {
    for (const i of [run % 2, 1 - (run % 2)]) {
      const start = performance.now()
      jobs[i]()
      const elapsed = performance.now() - start
      if (run >= 2) samples[i].push((elapsed * 1000) / frames.length)
    }
  }
  return samples.map((times) => +times.sort((a, b) => a - b)[3].toFixed(2))
}

for (const players of [2, 5, 10]) {
  const frames = replay(players)
  const before = jsonBytes(frames)
  const after = encode(frames, new SnapshotDecoder())
  const rate = (n: number) => (n * players * 3600) / seconds / seeds.length / 1e6
  console.log({
    players,
    frames: frames.length,
    bytesPerFrame: [before, after].map((n) => +(n / frames.length).toFixed(2)),
    roomMBPerHour: [before, after].map((n) => +rate(n).toFixed(2)),
    reductionPercent: +(100 * (1 - after / before)).toFixed(2),
    hoursPer5GB: [before, after].map((n) => +(5000 / rate(n)).toFixed(2)),
    encodeUsPerFrame: timing(frames),
  })
}
