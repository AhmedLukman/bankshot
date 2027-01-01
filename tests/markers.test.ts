import assert from 'node:assert/strict'
import test from 'node:test'
import { countdownPosition, nextFocusTick, pointerOffset, shotKind } from '../src/client/markers.js'
import { HEIGHT, WIDTH, type Frame } from '../src/shared/protocol.js'

test('FFA treats every other player as hostile even when lobby team numbers match', () => {
  assert.equal(shotKind('ffa', 'me', 'me', 0, 0), 'own')
  assert.equal(shotKind('ffa', 'bot', 'me', 0, 0), 'enemy')
  assert.equal(shotKind('ffa', 'rival', 'me', 1, 0), 'enemy')
})

test('a shot is identified relative to the viewer on either team', () => {
  for (const team of [0, 1] as const) {
    const other = team === 1 ? 0 : 1
    assert.equal(shotKind('teams', 'a', 'a', team, team), 'own')
    assert.equal(shotKind('teams', 'a', 'b', team, team), 'ally')
    assert.equal(shotKind('teams', 'a', 'c', team, other), 'enemy')
  }
  assert.equal(shotKind('teams', 'missing', 'me'), 'enemy')
})

test('Beast Hunt distinguishes the boss, the squad and your own ricochets', () => {
  assert.equal(shotKind('beast', 'beast', 'me', 1, 0), 'enemy')
  assert.equal(shotKind('beast', 'hunter', 'me', 0, 0), 'ally')
  assert.equal(shotKind('beast', 'me', 'me', 0, 0), 'own')
})

test('countdown clears the local spawn and its pointer in every maze row', () => {
  assert.equal(countdownPosition(), '50%')
  for (let y = 45; y < HEIGHT; y += 90) {
    const top = countdownPosition({ x: WIDTH / 2, y })
    const center = (Number.parseFloat(top) * HEIGHT) / 100
    assert.ok(Math.abs(center - y) > 220)
  }
})

test('a stationary pointer stays on one side throughout its pulse near edges and other tanks', () => {
  const edge = { x: 50, y: 45 + (11 * 184.8) / 60 }
  const center = { x: 500, y: 360 }
  const neighbor = { x: 505, y: 270 }
  for (const pulse of [0, 0.25, 0.5, 0.75, 1]) {
    assert.ok(pointerOffset(edge, [edge], 35, 1, pulse) > 0)
    assert.ok(pointerOffset(center, [center, neighbor], 35, 1, pulse) > 0)
    assert.ok(pointerOffset(center, [center], 35, 1, pulse) < 0)
  }
})

function frame(tick: number, alive: boolean, protectedSpawn = false): Frame {
  return {
    tick,
    shots: [],
    pickups: [],
    tanks: [{ id: 'me', x: 50, y: 45, angle: 0, alive, protected: protectedSpawn, power: null, ammo: 5 }],
  }
}

test('respawns survive skipped renders and protection ending immediately on fire', () => {
  const before = frame(192, true)
  const dead = frame(194, false)
  const back = frame(314, true)
  const protectedSpawn = frame(314, true, true)
  let focus = nextFocusTick(before, dead, 'me', 0)
  focus = nextFocusTick(dead, frame(312, false), 'me', focus)
  assert.equal(focus, 0)
  assert.equal(nextFocusTick(frame(312, false), back, 'me', focus), 314)
  assert.equal(nextFocusTick(frame(308, true), protectedSpawn, 'me', 0), 314)
  assert.equal(nextFocusTick(protectedSpawn, frame(316, true, true), 'me', 314), 314)
  assert.equal(nextFocusTick(back, frame(0, true), 'me', 314), 0)
  assert.equal(nextFocusTick(undefined, frame(0, true), 'me', 314), 0)
})

test('a gap spanning knockout and protection refocuses once on the recovered tank', () => {
  const before = frame(646, true)
  const recovered = frame(846, true)
  Object.assign(recovered.tanks[0], { x: 1150, y: 675 })
  const focus = nextFocusTick(before, recovered, 'me', 0)
  assert.equal(focus, 846)
  assert.equal(nextFocusTick(recovered, { ...recovered, tick: 848 }, 'me', focus), focus)
  assert.equal(nextFocusTick(before, frame(764, true), 'me', 0), 0)
  assert.equal(nextFocusTick(before, frame(766, true), 'me', 0), 766)
  assert.equal(nextFocusTick(before, frame(846, false), 'me', 0), 0)
})
