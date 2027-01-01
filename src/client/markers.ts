import { HEIGHT, type Frame, type Mode, type Team, type Vec } from '../shared/protocol.js'

export const shotColors = { own: '#ffda28', ally: '#43f2ff', enemy: '#ff234a' }
export type ShotKind = keyof typeof shotColors

// FFA lobby members still have team numbers. Only use them in modes with allies.
export function shotKind(mode: Mode, owner: string, myId: string, ownerTeam?: Team, myTeam?: Team): ShotKind {
  if (owner === myId) return 'own'
  if (mode !== 'ffa' && myTeam !== undefined && ownerTeam === myTeam) return 'ally'
  return 'enemy'
}

// Keep the countdown away from the player's tank and the space used by its pointer.
export function countdownPosition(tank?: Vec) {
  if (!tank || Math.abs(tank.y - HEIGHT / 2) > HEIGHT * 0.32) return '50%'
  return tank.y < HEIGHT / 2 ? '77%' : '23%'
}

export function labelDirection(tank: Vec, alive: readonly Vec[], half: number, offset: number) {
  const margin = offset + 21
  if (tank.y < margin) return 1
  if (tank.y > HEIGHT - margin) return -1
  const obstructed = alive.some(
    (t) => t !== tank && Math.abs(t.x - tank.x) < half + 22 && Math.abs(t.y - tank.y + offset) < 32,
  )
  return obstructed ? 1 : -1
}

export function pointerOffset(tank: Vec, alive: readonly Vec[], half: number, focus: number, pulse: number) {
  // Reserve the full travel of the pointer before animating it on the chosen side.
  const reach = 42 + 17 * focus
  const direction = labelDirection(tank, alive, half, reach)
  return direction * (reach - 4 * (1 - pulse) * focus)
}

// A two-second gap can hide a whole knockout, including protection if the
// tank fires immediately. Reorient the player after any interruption that long.
const refocusGap = 2 * 60

export function nextFocusTick(previous: Frame | undefined, frame: Frame, myId: string, lastFocus: number) {
  if (!previous || frame.tick < previous.tick) return frame.tick
  const tank = frame.tanks.find((t) => t.id === myId)
  if (!tank?.alive) return lastFocus
  if (frame.tick - previous.tick >= refocusGap) return frame.tick
  const before = previous.tanks.find((t) => t.id === myId)
  return !before?.alive || (tank.protected && !before.protected) ? frame.tick : lastFocus
}
