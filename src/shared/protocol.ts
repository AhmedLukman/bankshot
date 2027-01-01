export const COLORS = [
  '#ffbf21',
  '#ff5259',
  '#37baff',
  '#70d74d',
  '#ad7bff',
  '#ff79ba',
  '#1ddcca',
  '#ff812a',
  '#2e47dd',
  '#f5f6fc',
] as const
export const MODELS = ['Bulldog', 'Viper', 'Titan'] as const
export const MAX_PLAYERS = 10
export const WIDTH = 1200,
  HEIGHT = 720,
  RADIUS = 18,
  SHOT_RADIUS = 5
export const MAX_SHOTS = 5
export type Team = 0 | 1
export type Theme = 'canyon' | 'frost' | 'jungle'
export type Mode = 'ffa' | 'teams' | 'beast'
export type Profile = { name: string; color: number; model: number }
export type Member = Profile & {
  id: string
  team: Team
  bot: boolean
  boss?: boolean
  connected: boolean
  score: number
}
export type Input = {
  up: boolean
  down: boolean
  left: boolean
  right: boolean
  fire: boolean
  aim?: Vec
  seq?: number
}
export const idle = (): Input => ({ up: false, down: false, left: false, right: false, fire: false })
export type Vec = { x: number; y: number }
export type Wall = Vec & { w: number; h: number } // top-left corner
export type Power = 'shield' | 'spread' | 'speed'
export type Pickup = Vec & { id: number; kind: Power }
export type Tank = Vec & {
  id: string
  angle: number
  protected?: boolean
  alive: boolean
  power: Power | null
  ammo: number
}
export type Shot = Vec & { id: number; owner: string; vx: number; vy: number }
export type VolleyReceipt = { tick: number; lastId: number }
export type Frame = {
  tick: number
  tanks: Tank[]
  shots: Shot[]
  pickups: Pickup[]
  // Only present on the receiving player's prediction stream.
  ack?: number
  reload?: number
  // Skipped volleys whose launch times can no longer be inferred from reload.
  earlierVolleys?: VolleyReceipt[]
}
export type Phase = 'lobby' | 'countdown' | 'playing' | 'roundEnd' | 'finished'
export type Room = {
  code: string
  host: string
  players: Member[]
  phase: Phase
  target: number
  mode: Mode
  respawn: boolean
  theme: Theme
  scores: [number, number]
  winningTeam: Team | null
  round: number
  winner: string | null
  winnerName?: string // Keep the round result even if the winner leaves mid-banner.
  finalScore?: number // Free-for-all deathmatch leaders can leave after a draw.
  walls: Wall[]
  endsAt: number // epoch ms for countdown, roundEnd (0 otherwise)
}
export type Session = { id: string; token: string; code: string }
export type Reply = { ok: true; session?: Session } | { ok: false; error: string }
export type Ack = (reply: Reply) => void
export interface ToClient {
  room: (room: Room) => void
  score: (scores: [number, number], points: number[]) => void
  frame: (frame: Frame) => void
  snapshot: (data: Uint8Array) => void
  removed: (reason: string) => void
}
export interface ToServer {
  create: (profile: Profile, ack: Ack) => void
  join: (code: string, profile: Profile, ack: Ack) => void
  confirmSeat: (id: string) => void
  resume: (session: Session, ack: Ack) => void
  edit: (profile: Profile, ack: Ack) => void
  bot: (ack: Ack) => void
  balance: (ack: Ack) => void
  kick: (id: string, ack: Ack) => void
  respawn: (enabled: boolean, ack: Ack) => void
  mode: (mode: Mode, ack: Ack) => void
  theme: (theme: Theme, ack: Ack) => void
  team: (team: Team, ack: Ack) => void
  target: (points: number, ack: Ack) => void
  start: (ack: Ack) => void
  lobby: (ack: Ack) => void
  leave: (ack: Ack) => void
  input: (input: Input) => void
  pingTime: (ack: (time: number) => void) => void
}
