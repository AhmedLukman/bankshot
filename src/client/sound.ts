import type { Frame, Vec } from '../shared/protocol.js'

// Each non-looping effect is a stack of damped sweeps and filtered noise bursts.
// Generate each buffer once, then reuse it for every shot and ricochet.
type Layer = [ms: number, volume: number, startHz: number, endHz: number, noise?: boolean]
const effects = {
  click: [
    [55, 0.34, 860, 265],
    [26, 0.14, 3800, 900, true],
  ],
  tick: [
    [95, 0.29, 670, 630],
    [28, 0.11, 1550, 990],
  ],
  go: [
    [225, 0.36, 810, 1230],
    [115, 0.2, 170, 72],
    [75, 0.1, 2500, 400, true],
  ],
  victory: [
    [500, 0.38, 360, 2020],
    [460, 0.13, 770, 4090],
    [300, 0.19, 4200, 680, true],
  ],
  fire: [
    [170, 0.62, 245, 55],
    [125, 0.37, 2850, 175, true],
    [35, 0.2, 6300, 3100, true],
  ],
  bounce: [
    [108, 0.22, 1690, 775],
    [67, 0.13, 2620, 1100],
    [28, 0.16, 4800, 1900, true],
  ],
  explosion: [
    [560, 0.7, 900, 88, true],
    [380, 0.5, 140, 36],
    [145, 0.41, 4350, 620, true],
  ],
  pickup: [
    [240, 0.37, 410, 1680],
    [185, 0.12, 930, 3390],
  ],
  shield: [
    [170, 0.25, 1140, 180],
    [190, 0.28, 5200, 400, true],
  ],
  spawn: [
    [340, 0.35, 134, 720],
    [220, 0.19, 300, 1450, true],
  ],
} satisfies Record<string, Layer[]>
type Effect = keyof typeof effects

let muted = false
let audio: { context: AudioContext; output: GainNode; sounds: Map<Effect, AudioBuffer> } | undefined
const volume = 0.48

function synthesize(context: AudioContext, layers: Layer[]) {
  const rate = context.sampleRate
  const count = Math.ceil((rate * Math.max(...layers.map((layer) => layer[0]))) / 1000)
  const buffer = context.createBuffer(1, count, rate)
  const samples = buffer.getChannelData(0)
  for (const [ms, amplitude, from, to, noise] of layers) {
    const length = Math.floor((rate * ms) / 1000)
    let phase = 0,
      filtered = 0
    for (let i = 0; i < length; i++) {
      const t = i / length
      const frequency = from * (to / from) ** (from > to ? Math.sqrt(t) : t)
      const envelope = Math.min(1, i / (0.002 * rate)) * (1 - t) ** 2
      let value: number
      if (noise) {
        const k = Math.min(1, (5 * frequency) / rate)
        filtered += k * (Math.random() * 2 - 1 - filtered)
        value = filtered / Math.sqrt(k)
      } else {
        phase += (2 * Math.PI * frequency) / rate
        value = Math.sin(phase)
      }
      samples[i] += amplitude * envelope * value
    }
  }
  for (let i = 0; i < count; i++) samples[i] = Math.tanh(samples[i])
  return buffer
}

export function wake(): void {
  if (muted || typeof AudioContext === 'undefined') return
  try {
    if (!audio || audio.context.state === 'closed') {
      const context = new AudioContext({ latencyHint: 'interactive' })
      const output = context.createGain()
      output.gain.value = volume
      output.connect(context.destination)
      audio = { context, output, sounds: new Map() }
    }
    if (audio.context.state !== 'running') void audio.context.resume().catch(() => {})
  } catch {
    // Browsers may block audio. Leave gameplay usable and retry on the next gesture.
  }
}

export function setMuted(value: boolean): void {
  muted = value
  if (!muted) wake()
  if (!audio || audio.context.state === 'closed') return
  audio.output.gain.setTargetAtTime(muted ? 0 : volume, audio.context.currentTime, 0.008)
}

function play(kind: Effect, level = 1, pan = 0, pitch = 1) {
  if (muted || !audio || audio.context.state !== 'running' || document.hidden) return
  const { context, sounds, output } = audio
  if (!sounds.has(kind)) sounds.set(kind, synthesize(context, effects[kind]))
  const source = context.createBufferSource()
  source.buffer = sounds.get(kind)!
  source.playbackRate.value = pitch
  const gain = context.createGain()
  gain.gain.value = level
  source.connect(gain)
  if (pan && context.createStereoPanner) {
    const stereo = context.createStereoPanner()
    stereo.pan.value = pan
    gain.connect(stereo).connect(output)
  } else gain.connect(output)
  source.start()
}

export function click(): void {
  play('click')
}
export function tick(go: boolean): void {
  play(go ? 'go' : 'tick')
}
export function victory(): void {
  play('victory')
}

const cooldown: Partial<Record<Effect, number>> = {}
let quietUntil = 0

export function playLocalFire() {
  if (audio) quietUntil = audio.context.currentTime + 0.1
  play('fire', 1, 0, 0.94 + Math.random() * 0.12)
}

export function playFrame(previous: Frame | undefined, current: Frame, myId: string): void {
  if (!previous || current.tick <= previous.tick || current.tick - previous.tick > 12) return
  if (muted || !audio || audio.context.state !== 'running' || document.hidden) return

  const now = audio.context.currentTime
  const me = current.tanks.find((t) => t.id === myId)
  const listener = me?.alive ? me : { x: 600, y: 360 }
  type Cue = { kind: Effect; level: number; pan: number; priority: number; local: boolean }
  const cues: Cue[] = []
  function cue(kind: Effect, point: Vec, local: boolean, priority: number) {
    const distance = Math.hypot(point.x - listener.x, point.y - listener.y)
    const level = local ? 1 : 0.55 / (1 + (distance / 390) ** 2)
    if (level < 0.11 && kind !== 'explosion') return
    const pan = Math.max(-0.78, Math.min(0.78, (point.x - listener.x) / 660))
    cues.push({ kind, level, pan, local, priority: priority * level })
  }

  for (let i = 0; i < current.tanks.length; i++) {
    const tank = current.tanks[i]
    const before =
      previous.tanks[i]?.id === tank.id ? previous.tanks[i] : previous.tanks.find((t) => t.id === tank.id)
    if (!before) continue
    const local = tank.id === myId
    if (before.alive && !tank.alive) cue('explosion', tank, local, 6)
    else if (!before.alive && tank.alive && local) cue('spawn', tank, true, 4)
    else if (tank.power && tank.power !== before.power) cue('pickup', tank, local, 3)
    else if (before.power === 'shield' && !tank.power) cue('shield', tank, local, 3)
  }
  // Both snapshots are in ascending shot ID order, including after a bounce.
  let j = 0
  for (const shot of current.shots) {
    while (j < previous.shots.length && previous.shots[j].id < shot.id) j++
    const before = previous.shots[j]
    if (before?.id !== shot.id) {
      // The local muzzle flash and sound already ran on the input timeline.
      if (shot.owner !== myId || current.ack === undefined) cue('fire', shot, shot.owner === myId, 2)
    } else if (
      (before.vx !== shot.vx || before.vy !== shot.vy) &&
      Math.hypot(before.vx - shot.vx, before.vy - shot.vy) > 3
    ) {
      cue('bounce', shot, shot.owner === myId, 0.7)
    }
  }
  if (!cues.length) return

  // Collapse shotgun volleys and simultaneous impacts. A nearby blast should never
  // prevent the player's own cannon or respawn cue from sounding.
  cues.sort((a, b) => Number(b.local) - Number(a.local) || b.priority - a.priority)
  let played = 0
  for (const cue of cues) {
    const { kind, local, level, pan } = cue
    if (!local && (now < quietUntil || played)) continue
    if (now < (cooldown[kind] ?? 0) && (!local || kind === 'bounce' || played)) continue
    const delay = kind === 'bounce' ? 0.16 : kind === 'fire' ? 0.105 : 0.18
    cooldown[kind] = now + delay
    quietUntil = now + (local ? 0.1 : 0.075)
    play(kind, level, pan, 0.94 + Math.random() * 0.12)
    if (++played === 2) break
  }
}
