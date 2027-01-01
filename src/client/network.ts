import { useSyncExternalStore } from 'react'
import { io, type Socket } from 'socket.io-client'
import type { Room, Session, Frame, ToClient, ToServer, Reply, Ack } from '../shared/protocol.js'
import { clientOptions } from '../shared/wire.js'
import { nextFocusTick } from './markers.js'
import { playFrame } from './sound.js'

type State = {
  session?: Session
  room?: Room
  connected: boolean
  busy: boolean
  note: string
  ping: number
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
  ping: 0,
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
export const socket: Socket<ToClient, ToServer> = io({ ...clientOptions, autoConnect: false })
let leaving: Session | undefined
let latencyTimer: ReturnType<typeof setInterval> | undefined
function sessionChanged(session?: Session) {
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
  socket.timeout(3500).volatile.emit('pingTime', (err, now) => {
    if (err) return
    const ping = Date.now() - time
    if (ping < 3000) set({ ping, offset: now - time - ping / 2 })
  })
}

socket.on('connect', async () => {
  set({ connected: true })
  latency()
  latencyTimer = setInterval(latency, 5000)
  const session = state.session
  if (session && (await send('resume', session)) && leaving === session) await send('leave')
})
socket.on('disconnect', () => {
  clearInterval(latencyTimer)
  // Socket.IO flushes buffered packets before the next connect event. Commands
  // from the previous seat must never run before resume on the new connection.
  socket.sendBuffer.length = 0
  set({ connected: false, busy: false })
})
socket.on('removed', (reason) => {
  sessionChanged()
  notify(reason)
})
socket.on('room', (room) => {
  if (room.code !== state.session?.code) return
  if (room.phase === 'lobby' || room.round !== state.room?.round) {
    frames.latest = frames.previous = undefined
  }
  set({ room })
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
