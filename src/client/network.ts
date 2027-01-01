import { useSyncExternalStore } from 'react'
import { io, type Socket } from 'socket.io-client'
import type { Room, Session, Frame, Input, ToClient, ToServer, Reply, Ack } from '../shared/protocol.js'
import { clientOptions } from '../shared/wire.js'
import { nextFocusTick } from './markers.js'
import { playFrame, playLocalFire } from './sound.js'
import { Prediction } from './prediction.js'

type State = {
  session?: Session
  room?: Room
  connected: boolean
  busy: boolean
  note: string
  ping?: number
  offset: number
}
const key = 'bankshot.session'
const params = new URLSearchParams(location.search)
export const inviteCode = params.get('room')?.toUpperCase().slice(0, 5)
function readSession(): Session | undefined {
  try {
    const session = JSON.parse(sessionStorage.getItem(key) || 'null')
    return session && (!inviteCode || session.code === inviteCode) ? session : undefined
  } catch {
    return undefined
  }
}
let state: State = {
  session: readSession(),
  connected: false,
  busy: false,
  note: '',
  offset: 0,
}
const listeners = new Set<() => void>()
const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => {
    listeners.delete(f)
  }
}
export const useNetwork = () => useSyncExternalStore(subscribe, () => state)
function set(delta: Partial<State>) {
  state = { ...state, ...delta }
  listeners.forEach((f) => f())
}

let noteTimer: number
export function notify(note: string) {
  clearTimeout(noteTimer)
  set({ note })
  noteTimer = window.setTimeout(() => set({ note: '' }), 3800)
}

export const frames: { latest?: Frame; previous?: Frame; time: number; focusTick: number } = {
  time: 0,
  focusTick: 0,
}
export const socket: Socket<ToClient, ToServer> = io({
  ...clientOptions,
  auth: { ...clientOptions.auth, prediction: true, volleyHistory: true },
  autoConnect: false,
})
export const prediction = new Prediction(playLocalFire)
let countdownFire: Input | undefined

function resetControls() {
  countdownFire = undefined
  prediction.reset()
}

export function sendInput(input: Input) {
  const phase = state.room?.phase
  if (!socket.connected || (phase !== 'playing' && phase !== 'countdown')) return
  if (phase === 'countdown') {
    // A press and release can both reach the server after GO. Send driving
    // and aim as usual, but only commit a held trigger when play starts.
    countdownFire = input.fire ? { ...input } : undefined
    if (input.fire) input = { ...input, fire: false }
  }
  const command =
    frames.latest?.ack === undefined
      ? input
      : prediction.command(input, performance.now(), phase === 'countdown')
  socket.emit('input', command)
}
let leaving: Session | undefined
let latencyTimer: ReturnType<typeof setInterval> | undefined
// Keep prediction on the last valid RTT if the HUD has no fresh sample.
let predictionPing = 0
function sessionChanged(session?: Session) {
  resetControls()
  leaving = undefined
  set({ session, room: undefined })
  try {
    if (session) sessionStorage.setItem(key, JSON.stringify(session))
    else sessionStorage.removeItem(key)
  } catch {
    /* A storage-disabled tab can still play until refresh. */
  }
  history.replaceState(null, '', location.pathname)
}
function latency() {
  if (!socket.connected) return
  const time = Date.now()
  const transport = socket.io.engine.transport
  // A volatile ping can disappear while Engine.IO is upgrading. We need a
  // real RTT sample before the player starts driving, including on reconnect.
  socket.timeout(3500).emit('pingTime', (err, now) => {
    if (!socket.connected || socket.io.engine.transport !== transport) return
    const ping = Date.now() - time
    if (err || ping < 0 || ping >= 3000) return set({ ping: undefined })
    predictionPing = ping
    set({ ping, offset: now - time - ping / 2 })
  })
}

socket.on('connect', async () => {
  set({ connected: true })
  latency()
  socket.io.engine.once('upgrade', latency)
  latencyTimer = setInterval(latency, 5000)
  const session = state.session
  if (session && (await send('resume', session)) && leaving === session) await send('leave')
})
socket.on('disconnect', () => {
  resetControls()
  predictionPing = 0
  clearInterval(latencyTimer)
  // Socket.IO flushes buffered packets before the next connect event. Commands
  // from the previous seat must never run before resume on the new connection.
  socket.sendBuffer.length = 0
  set({ connected: false, busy: false, ping: undefined })
})
socket.on('removed', (reason) => {
  sessionChanged()
  notify(reason)
})
socket.on('room', (room) => {
  if (room.code !== state.session?.code) return
  if (
    room.phase === 'lobby' ||
    (room.phase === 'countdown' && state.room?.phase !== 'countdown') ||
    room.round !== state.room?.round
  ) {
    frames.latest = frames.previous = undefined
    resetControls()
  }
  const starting = room.phase === 'playing' && state.room?.phase === 'countdown'
  if (starting && frames.latest) {
    prediction.receive(frames.latest, state.session.id, room, performance.now(), predictionPing)
  }
  if (room.phase === 'finished' || room.phase === 'roundEnd') resetControls()
  set({ room })
  if (starting && countdownFire) {
    sendInput(countdownFire)
    countdownFire = undefined
  }
})
socket.on('score', (scores, points) => {
  const { room } = state
  if (!room || room.players.length !== points.length) return
  const players = room.players.map((p, i) => (p.score === points[i] ? p : { ...p, score: points[i] }))
  set({ room: { ...room, players, scores } })
})
socket.on('frame', (frame) => {
  if (!state.room || !state.session) return
  frames.focusTick = nextFocusTick(frames.latest, frame, state.session.id, frames.focusTick)
  frames.previous = frames.latest && frames.latest.tick < frame.tick ? frames.latest : undefined
  frames.latest = frame
  frames.time = performance.now()
  prediction.receive(frame, state.session.id, state.room, frames.time, predictionPing)
  if (!document.hidden) playFrame(frames.previous, frame, state.session.id)
})

type Action = Exclude<keyof ToServer, 'input' | 'pingTime' | 'confirmSeat'>
type Args<K extends Action> = Parameters<ToServer[K]> extends [...infer P, Ack] ? P : never
export async function send<K extends Action>(event: K, ...args: Args<K>): Promise<boolean> {
  if (!state.connected) {
    notify('Reconnecting to the server…')
    return false
  }
  if (state.busy) {
    notify('Waiting for the previous action to finish…')
    return false
  }
  const connection = socket.id
  if (event === 'leave') leaving = state.session
  set({ busy: true, note: '' })
  try {
    const result = await new Promise<Reply>((resolve, reject) => {
      const ack = (err: Error | null, reply: Reply) => {
        if (err || socket.id !== connection) {
          reject(err)
          return
        }
        // Save the seat synchronously before the next packet delivers the room.
        if (reply.ok && reply.session && event !== 'resume') {
          sessionChanged(reply.session)
          socket.emit('confirmSeat', reply.session.id)
        }
        resolve(reply)
      }
      const s = socket.timeout(6500)
      ;(s.emit as (event: K, ...values: unknown[]) => void)(event, ...args, ack)
    })
    if (socket.id !== connection) return false
    if (!result.ok) {
      if (event === 'resume') {
        const alreadyLeft = !!leaving
        sessionChanged()
        if (alreadyLeft) return false
      }
      if (event === 'leave') leaving = undefined
      notify(result.error)
      return false
    }
    if (event === 'leave') sessionChanged()
    return true
  } catch {
    if (!socket.connected || socket.id !== connection) return false
    notify('The server took too long. Reconnecting…')
    socket.disconnect().connect()
    return false
  } finally {
    if (socket.id === connection) set({ busy: false })
  }
}

socket.connect()
