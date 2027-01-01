import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { Simulation } from '../build/shared/simulation.js'

// Optionally supply an older build/shared/simulation.js for a paired run.
const versions = [Simulation]
if (process.argv[2]) versions.unshift((await import(pathToFileURL(process.argv[2]).href)).Simulation)
const drivers = Array.from({ length: 10 }, (_, i) => ({ id: String(i), bot: false }))
const bots = drivers.map((p, i) => ({ ...p, bot: i !== 0 }))
const boss = { id: 'beast', team: 1, boss: true, bot: true }
const modes = {
  players: drivers,
  ffa: bots,
  teams: bots.map((p, i) => ({ ...p, team: i % 2 })),
  beast: [...bots.map((p) => ({ ...p, team: 0 })), boss],
  solo: [{ ...drivers[0], team: 0 }, boss],
}
const inputs = Array.from(
  { length: 960 },
  (_, t) =>
    new Map(
      drivers.map(({ id }, i) => [
        id,
        {
          up: (t + i * 5) % 225 < 190,
          down: (t + i * 17) % 222 > 209,
          left: (t + i * 20) % 120 < 26,
          right: (t + i * 29) % 130 >= 116,
          fire: (t + i * 9) % 60 < 41,
          aim:
            t % 240 < 138
              ? { x: 600 + 500 * Math.cos(i * 5 + t / 120), y: 360 + 290 * Math.sin(i * 2 + t / 77) }
              : undefined,
        },
      ]),
    ),
)
const steps = 2900
function run(Sim, roster, seed) {
  let ticks = 0,
    kills = 0,
    elapsed = 0
  const rounds = []
  while (ticks < steps) {
    // Restart a finished hunt outside the timed section. Use a distinct,
    // deterministic maze for each round in both versions of a paired run.
    const sim = new Sim(roster, seed + rounds.length * 1000, true)
    // Older builds predate the currentTanks getter.
    const beast = roster.at(-1).boss ? (sim.currentTanks?.at(-1) ?? sim.beast.tank) : undefined
    const start = performance.now()
    while (ticks < steps && beast?.alive !== false) {
      kills += sim.step(inputs[ticks % inputs.length]).length
      ticks++
    }
    elapsed += performance.now() - start
    rounds.push(sim.frame())
  }
  return { us: (elapsed * 1000) / steps, kills, rounds }
}
for (const Sim of versions) for (const roster of Object.values(modes)) run(Sim, roster, 30)
for (const [name, roster] of Object.entries(modes)) {
  const samples = versions.map(() => [])
  for (let i = 0; i < 7; i++) {
    const order = versions.map((_, j) => j)
    if (i % 2) order.reverse()
    let first
    for (const j of order) {
      const { us, ...result } = run(versions[j], roster, 721 + i)
      samples[j].push(us)
      if (first) assert.deepEqual(result, first)
      first = result
    }
  }
  const medians = samples.map((times) => +times.sort((a, b) => a - b)[3].toFixed(2))
  console.log(name, 'median microseconds per tick', medians)
}
