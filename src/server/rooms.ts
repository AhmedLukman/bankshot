import { randomBytes, randomInt, randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import type { Server, Socket } from 'socket.io'
import {
  COLORS,
  MAX_PLAYERS,
  MODELS,
  idle,
  type Ack,
  type Frame,
  type Input,
  type Member,
  type Profile,
  type Room,
  type ToClient,
  type ToServer,
  type VolleyReceipt,
} from '../shared/protocol.js'
import { PLAYER_RELOAD, SHELL_LIFETIME, Simulation } from '../shared/simulation.js'
import {
  resetsHistory,
  SnapshotEncoder,
  snapshotKind,
  STREAM,
  withReceipt,
  type SnapshotKind,
} from '../shared/snapshots.js'

type GameSocket = Socket<ToServer, ToClient>
type GameServer = Server<ToServer, ToClient>
type Timer = ReturnType<typeof setTimeout>
type Guest = {
  room: Match
  player: Member
  token: string
  confirmed: boolean
  socket: GameSocket | null
  expiry: Timer | null
  lastInput: number
  stream: boolean
  history: number
  ack?: number
  missedVolleys?: VolleyReceipt[]
}
type Timing = {
  countdownMs: number
  roundEndMs: number
  graceMs: number
  roundTicks: number
  deathmatchTicks: number
}
const defaults: Timing = {
  countdownMs: 3000,
  roundEndMs: 2500,
  graceMs: 15000,
  roundTicks: 120 * 60,
  deathmatchTicks: 300 * 60,
}
const stepMs = 1000 / 60
const maxVolleyHistory = Math.ceil(SHELL_LIFETIME / PLAYER_RELOAD)
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const botNames = ['Sprocket', 'Clutch', 'Nitro', 'Axle', 'Rivet', 'Flint', 'Blitz', 'Chisel', 'Bolt']
const beast = { id: 'beast', bot: true, team: 1, boss: true } as const

function generateCode() {
  return Array.from({ length: 5 }, () => alphabet[randomInt(alphabet.length)]).join('')
}

function profile(value: Profile): Profile | null {
  if (typeof value?.name !== 'string' || value.name.length > 64) return null
  const name = value.name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim()
  const { color, model } = value
  if (!name || Array.from(name).length > 16) return null
  if (!Number.isInteger(color) || color < 0 || color >= COLORS.length) return null
  if (!Number.isInteger(model) || model < 0 || model >= MODELS.length) return null
  return { name, color, model }
}

function freeColor(players: Member[], preferred: number, self?: string) {
  let color = preferred
  while (players.some((p) => p.id !== self && p.color === color)) color = (color + 1) % COLORS.length
  return color
}

function reply(ack: Ack, error?: string) {
  if (typeof ack === 'function') ack(error ? { ok: false, error } : { ok: true })
}

function missingTeam(state: Room) {
  return state.mode === 'teams' && state.players.every((p) => p.team === state.players[0].team)
}

function teamDifference(players: Member[]) {
  return players.reduce((difference, p) => difference + (p.team === 0 ? 1 : -1), 0)
}

function defaultTarget(state: Room) {
  return state.mode === 'beast' ? 1 : state.respawn ? 10 : 5
}

// Only state crosses the wire. In particular, reconnect tokens never enter public player records.
class Match {
  readonly state: Room
  readonly guests = new Map<string, Guest>()
  private readonly inputs = new Map<string, Input>()
  private readonly taps = new Set<string>()
  private sim: Simulation | null = null
  private timer: Timer | null = null
  private last = 0
  private pendingMs = 0
  private readonly encoder = new SnapshotEncoder()
  private lastFrame?: Frame
  private priorFrame?: Frame

  constructor(
    code: string,
    private io: GameServer,
    private timing: Timing,
  ) {
    this.state = {
      code,
      host: '',
      players: [],
      phase: 'lobby',
      target: 5,
      round: 0,
      winner: null,
      walls: [],
      endsAt: 0,
      mode: 'ffa',
      theme: 'canyon',
      respawn: false,
      scores: [0, 0],
      winningTeam: null,
    }
  }

  publish() {
    this.io.to(this.state.code).emit('room', this.state)
  }

  private forPlayer(guest: Guest, packet: Uint8Array) {
    if (guest.ack === undefined) return packet
    const sim = this.sim!
    // The normal reload receipt already identifies the most recent launch
    // until its cooldown ends. Only send the missing history on recovery.
    const earlier = guest.missedVolleys?.filter((v) => sim.currentTick - v.tick >= PLAYER_RELOAD)
    guest.missedVolleys = undefined
    return withReceipt(packet, guest.ack, sim.remainingReload(guest.player.id), earlier)
  }

  sync(guest: Guest) {
    guest.history = 0
    guest.missedVolleys = undefined
    if (!this.sim || !guest.socket) return
    const frame = this.sim.frame()
    if (guest.stream) guest.socket.emit('snapshot', this.forPlayer(guest, this.encoder.encode(frame)))
    else guest.socket.emit('frame', frame)
  }

  // Share the same payload across all caught-up clients. If a transport is busy,
  // discard stale movement as before and give just that player a fresh keyframe
  // on the next writable tick. Never send a delta against a skipped snapshot.
  private broadcast(frame: Frame, kind: SnapshotKind) {
    const packets: Uint8Array[] = []
    const reset = resetsHistory(kind)
    const urgent = kind === 'boundary' || kind === 'knockout'
    // Older decoders only accept deltas spaced two ticks apart.
    const adjacent = this.lastFrame?.tick === frame.tick - 1
    for (const guest of this.guests.values()) {
      const { socket } = guest
      if (!socket) continue
      if (!urgent && !socket.conn.transport.writable) {
        guest.history = 0
        if (guest.ack !== undefined && socket.handshake.auth?.volleyHistory === true) {
          const reload = this.sim!.remainingReload(guest.player.id)
          const tick = frame.tick + reload - PLAYER_RELOAD
          if (reload && tick > (this.lastFrame?.tick ?? 0)) {
            // IDs increase across all tanks. Each boundary separates volleys
            // even if pellets hit before recovery. Bound storage to one lifetime.
            const missed = (guest.missedVolleys ??= [])
            if (missed.length >= maxVolleyHistory) missed.shift()
            missed.push({ tick, lastId: frame.shots.at(-1)?.id ?? 0 })
          }
        }
        continue
      }
      if (!guest.stream) {
        socket.emit('frame', frame)
        continue
      }
      const legacyReset = adjacent && socket.handshake.auth?.adjacent !== true
      const depth = reset || legacyReset ? 0 : guest.history
      const packet = (packets[depth] ??= this.encoder.encode(
        frame,
        depth >= 1 ? this.lastFrame : undefined,
        depth >= 2 ? this.priorFrame : undefined,
      ))
      socket.emit('snapshot', this.forPlayer(guest, packet))
      guest.history = Math.min(depth + 1, 2)
    }
    this.priorFrame = reset ? undefined : this.lastFrame
    this.lastFrame = frame
  }

  private publishScore() {
    const { scores, players } = this.state
    const points = players.map((p) => p.score)
    for (const { socket, stream } of this.guests.values()) {
      if (stream) socket?.emit('score', scores, points)
      else socket?.emit('room', this.state)
    }
  }

  add(data: Profile, bot: boolean): Member {
    const { players } = this.state
    const player: Member = {
      ...data,
      color: freeColor(players, data.color),
      id: randomBytes(6).toString('base64url'),
      team: this.state.mode !== 'beast' && teamDifference(players) > 0 ? 1 : 0,
      score: 0,
      bot,
      connected: true,
    }
    players.push(player)
    if (!this.state.host) this.state.host = player.id
    return player
  }

  addBot() {
    const name = botNames.find((n) => !this.state.players.some((p) => p.bot && p.name === n))!
    this.add({ name, color: randomInt(COLORS.length), model: randomInt(MODELS.length) }, true)
  }

  remove(id: string) {
    this.resetKeys(id)
    this.guests.delete(id)
    const state = this.state
    // Check the winning score before removing it from the roster.
    const matchWinnerLeft =
      state.winner === id &&
      (state.phase === 'finished' || (state.phase === 'roundEnd' && this.reachedTarget()))
    state.players = state.players.filter((p) => p.id !== id)
    if (!this.guests.size) {
      this.stop()
      return
    }
    if (state.host === id) {
      const players = state.players.filter((p) => !p.bot)
      state.host = (players.find((p) => p.connected) ?? players[0]!).id
    }
    const incomplete =
      (state.mode !== 'beast' && state.players.length < 2) || missingTeam(state) || matchWinnerLeft
    if (state.phase !== 'lobby' && incomplete) {
      this.lobby()
      return
    }
    this.sim?.remove(id)
    this.publish()
    if (this.sim) this.broadcast(this.sim.frame(), 'boundary')
  }

  keys(guest: Guest, raw: Input) {
    if (!raw || (this.state.phase !== 'playing' && this.state.phase !== 'countdown')) return
    const id = guest.player.id
    const seq = raw.seq
    guest.lastInput = performance.now()
    // During countdown only held controls carry into play. Once playing, keep
    // a tap even if both edges arrive within the same simulation tick.
    if (this.state.phase === 'playing' && raw.fire === true && !this.inputs.get(id)?.fire) this.taps.add(id)
    this.inputs.set(id, {
      up: raw.up === true,
      down: raw.down === true,
      left: raw.left === true,
      right: raw.right === true,
      fire: raw.fire === true,
      seq: seq !== undefined && Number.isInteger(seq) && seq >= 0 && seq <= 65535 ? seq : undefined,
      aim:
        raw.aim && Number.isFinite(raw.aim.x) && Number.isFinite(raw.aim.y)
          ? { x: raw.aim.x, y: raw.aim.y }
          : undefined,
    })
  }

  resetKeys(id: string) {
    this.inputs.delete(id)
    this.taps.delete(id)
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.priorFrame = this.lastFrame = undefined
    this.inputs.clear()
    this.taps.clear()
  }

  lobby() {
    this.stop()
    this.sim = null
    this.resetScores()
    this.state.phase = 'lobby'
    this.state.walls = []
    this.state.endsAt = 0
    this.publish()
  }

  private resetScores() {
    this.state.round = 0
    this.state.scores = [0, 0]
    this.state.winner = null
    this.state.winnerName = undefined
    this.state.finalScore = undefined
    this.state.winningTeam = null
    for (const p of this.state.players) p.score = 0
  }

  start() {
    this.resetScores()
    this.beginRound()
    this.timer = setInterval(() => this.advance(), stepMs)
  }

  private beginRound() {
    const state = this.state
    this.inputs.clear()
    this.taps.clear()
    for (const guest of this.guests.values()) if (guest.ack !== undefined) guest.ack = 0
    const roster: ConstructorParameters<typeof Simulation>[0] = state.players.map(({ id, bot, team }) =>
      state.mode === 'ffa' ? { id, bot } : { id, bot, team },
    )
    // The boss occupies an arena slot of its own, outside the ten-player lobby.
    if (state.mode === 'beast') roster.push(beast)
    this.sim = new Simulation(roster, undefined, state.respawn)
    state.round++
    state.winner = null
    state.winnerName = undefined
    state.winningTeam = null
    state.walls = this.sim.walls
    state.phase = 'countdown'
    state.endsAt = Date.now() + this.timing.countdownMs
    this.publish()
    this.broadcast(this.sim.frame(), 'boundary')
  }

  private advance() {
    const state = this.state
    const sim = this.sim!
    if (state.phase === 'roundEnd') {
      if (Date.now() < state.endsAt) return
      if (!this.reachedTarget()) return this.beginRound()
      this.stop()
      state.phase = 'finished'
      state.endsAt = 0
      this.publish()
      return
    }
    const now = performance.now()
    if (state.phase === 'countdown') {
      if (Date.now() < state.endsAt) return
      state.phase = 'playing'
      state.endsAt = 0
      this.pendingMs = 0
      this.last = now
      this.publish()
    }
    for (const guest of this.guests.values()) {
      if (now - guest.lastInput > 1500) this.resetKeys(guest.player.id)
    }
    // Use fixed physics steps independent of timer jitter. Cap catch-up after a suspended host.
    this.pendingMs += Math.min(8 * stepMs, now - this.last)
    this.last = now
    while (this.pendingMs >= stepMs) {
      this.pendingMs -= stepMs
      let keys = this.inputs
      if (this.taps.size) {
        keys = new Map(this.inputs)
        for (const id of this.taps) keys.set(id, { ...(keys.get(id) ?? idle()), fire: true })
        this.taps.clear()
      }
      const kills = sim.step(keys)
      // Countdown and roster changes can broadcast a frame between an input
      // arriving and the tick that actually consumes it. Only acknowledge here.
      for (const guest of this.guests.values()) {
        if (guest.ack !== undefined) guest.ack = keys.get(guest.player.id)?.seq ?? guest.ack
      }
      const ended =
        state.respawn && state.mode !== 'beast'
          ? this.deathmatchScore(kills, sim.currentTick)
          : this.roundScore(sim)
      // A score update can make the transport busy on this same tick. Queue
      // the knockout with it, even between the usual 30 Hz movement updates.
      const kind = ended ? 'boundary' : snapshotKind(sim.currentTick, sim.knockout)
      if (kind) this.broadcast(sim.frame(), kind)
      if (ended) {
        this.publish()
        return
      }
    }
  }

  private reachedTarget() {
    const { players, scores, mode, target } = this.state
    return mode === 'ffa' ? players.some((p) => p.score >= target) : scores.some((s) => s >= target)
  }

  private roundScore(sim: Simulation) {
    const state = this.state
    const tick = sim.currentTick
    // The simulation preserves roster order. The optional Beast is appended last.
    const tanks = sim.currentTanks
    let survivors = 0,
      survivor: Member | undefined,
      teams = 0
    for (let i = 0; i < state.players.length; i++) {
      if (!tanks[i].alive) continue
      survivor = state.players[i]
      survivors++
      teams |= 1 << survivor.team
    }
    if (state.mode === 'beast') {
      const bossAlive = tanks[state.players.length].alive
      const wiped = !state.respawn && !survivors
      if (bossAlive && !wiped && tick < this.timing.roundTicks) return false
      state.winningTeam = bossAlive ? 1 : 0
    } else if (state.mode === 'teams') {
      if (teams === 3 && tick < this.timing.roundTicks) return false
      if (teams === 1 || teams === 2) state.winningTeam = teams === 1 ? 0 : 1
    } else {
      if (survivors > 1 && tick < this.timing.roundTicks) return false
      if (survivors === 1 && survivor) {
        state.winner = survivor.id
        state.winnerName = survivor.name
        survivor.score++
      }
    }
    if (state.winningTeam !== null) {
      state.scores[state.winningTeam]++
      for (const p of state.players) if (p.team === state.winningTeam) p.score++
    }
    state.phase = 'roundEnd'
    state.endsAt = Date.now() + this.timing.roundEndMs
    return true
  }

  private deathmatchScore(kills: string[], tick: number) {
    const state = this.state
    // All knockouts from the same physics step count, regardless of shell order.
    for (const id of kills) {
      const player = state.players.find((p) => p.id === id)
      if (!player) continue
      player.score++
      if (state.mode === 'teams') state.scores[player.team]++
    }
    if (tick < this.timing.deathmatchTicks && !this.reachedTarget()) {
      if (kills.length) this.publishScore()
      return false
    }
    if (state.mode === 'teams') {
      const [left, right] = state.scores
      state.winningTeam = left === right ? null : left > right ? 0 : 1
    } else {
      const best = Math.max(...state.players.map((p) => p.score))
      const leaders = state.players.filter((p) => p.score === best)
      state.finalScore = best
      state.winner = leaders.length === 1 ? leaders[0].id : null
    }
    state.phase = 'finished'
    this.stop()
    return true
  }
}

export function attachRooms(io: GameServer, options: Partial<Timing> = {}) {
  const timing = { ...defaults, ...options }
  const rooms = new Map<string, Match>()
  const active = new Map<GameSocket, Guest>()

  function forget(room: Match, id: string, kicked = false) {
    const guest = room.guests.get(id)
    if (guest?.expiry) clearTimeout(guest.expiry)
    if (guest?.socket) {
      active.delete(guest.socket)
      guest.socket.leave(room.state.code)
      if (kicked) guest.socket.emit('removed', 'The host removed you from the room.')
    }
    room.remove(id)
    if (!room.guests.size) rooms.delete(room.state.code)
  }

  function bind(socket: GameSocket, guest: Guest, ack: Ack) {
    const { room, player, token } = guest
    const { code } = room.state
    if (guest.expiry) clearTimeout(guest.expiry)
    guest.expiry = null
    if (guest.socket && guest.socket !== socket) {
      active.delete(guest.socket)
      guest.socket.leave(code)
      guest.socket.emit('removed', 'Your tank reconnected in another tab.')
    }
    room.resetKeys(player.id)
    guest.socket = socket
    guest.stream = socket.handshake.auth?.stream === STREAM
    guest.ack = guest.stream && socket.handshake.auth?.prediction === true ? 0 : undefined
    active.set(socket, guest)
    player.connected = true
    socket.join(code)
    ack({ ok: true, session: { code, id: player.id, token } })
    room.publish()
    room.sync(guest)
  }

  function connect(socket: GameSocket) {
    function enter(code: string | null, raw: Profile, ack: Ack) {
      if (typeof ack !== 'function') return
      if (active.has(socket)) return reply(ack, 'Leave your current room first.')
      const data = profile(raw)
      if (!data) return reply(ack, 'Choose a valid tank and a name of 1–16 characters.')
      let room: Match
      if (code === null) {
        let key = generateCode()
        while (rooms.has(key)) key = generateCode()
        room = new Match(key, io, timing)
        rooms.set(key, room)
      } else {
        const found = typeof code === 'string' && rooms.get(code.trim().toUpperCase())
        if (!found) return reply(ack, 'Room not found. Check the code and try again.')
        if (found.state.phase !== 'lobby')
          return reply(ack, 'Match in progress. Wait for the host to open the lobby.')
        if (found.state.players.length >= MAX_PLAYERS) return reply(ack, 'This room is full.')
        room = found
      }
      const player = room.add(data, false)
      const guest: Guest = {
        room,
        player,
        token: randomUUID(),
        // Older clients do not send a receipt. Preserve their reconnect grace.
        confirmed: socket.handshake.auth?.confirmSeat !== true,
        socket: null,
        expiry: null,
        lastInput: 0,
        stream: false,
        history: 0,
      }
      room.guests.set(player.id, guest)
      bind(socket, guest, ack)
    }

    function host(ack: Ack, lobbyOnly = true) {
      const guest = active.get(socket)
      if (!guest || guest.player.id !== guest.room.state.host) return reply(ack, 'Only the host can do that.')
      if (lobbyOnly && guest.room.state.phase !== 'lobby') return reply(ack, 'Return to the lobby first.')
      return guest.room
    }

    socket.on('pingTime', (ack) => {
      if (typeof ack === 'function') ack(Date.now())
    })
    socket.on('create', (data, ack) => enter(null, data, ack))
    socket.on('join', (code, data, ack) => enter(code ?? '', data, ack))
    socket.on('confirmSeat', (id) => {
      const guest = active.get(socket)
      if (guest && guest.player.id === id) guest.confirmed = true
    })
    socket.on('resume', (session, ack) => {
      if (typeof ack !== 'function') return
      const guest = rooms.get(session?.code)?.guests.get(session?.id)
      if (!guest || guest.token !== session.token)
        return reply(ack, 'This session has expired. Join again with a room code.')
      if (active.has(socket) && active.get(socket) !== guest)
        return reply(ack, 'Leave your current room first.')
      guest.confirmed = true
      bind(socket, guest, ack)
    })
    socket.on('edit', (raw, ack) => {
      const guest = active.get(socket)
      if (!guest || guest.room.state.phase !== 'lobby') return reply(ack, 'Edit your tank in the lobby.')
      const data = profile(raw)
      if (!data) return reply(ack, 'Choose a valid tank and a name of 1–16 characters.')
      data.color = freeColor(guest.room.state.players, data.color, guest.player.id)
      Object.assign(guest.player, data)
      reply(ack)
      guest.room.publish()
    })
    socket.on('bot', (ack) => {
      const room = host(ack)
      if (!room) return
      if (room.state.players.length >= MAX_PLAYERS) return reply(ack, 'This room is full.')
      room.addBot()
      reply(ack)
      room.publish()
    })
    socket.on('balance', (ack) => {
      const room = host(ack)
      if (!room) return
      const { mode, players } = room.state
      if (mode !== 'teams') return reply(ack, 'Choose team mode to balance teams.')
      const needed = Math.abs(teamDifference(players))
      if (!needed) return reply(ack, 'Teams are already balanced.')
      if (players.length + needed > MAX_PLAYERS) return reply(ack, 'Not enough open slots. Switch teams first.')
      for (let i = 0; i < needed; i++) room.addBot()
      reply(ack)
      room.publish()
    })
    socket.on('kick', (id, ack) => {
      const room = host(ack)
      if (!room) return
      if (id === room.state.host || !room.state.players.some((p) => p.id === id))
        return reply(ack, 'Select another tank.')
      reply(ack)
      forget(room, id, true)
    })
    socket.on('target', (points, ack) => {
      const room = host(ack)
      if (!room) return
      const choices = room.state.mode === 'beast' ? [1, 3, 5] : room.state.respawn ? [5, 10, 20] : [3, 5, 10]
      if (!choices.includes(points)) return reply(ack, 'Choose a valid score for this mode.')
      room.state.target = points
      reply(ack)
      room.publish()
    })
    socket.on('theme', (theme, ack) => {
      const room = host(ack)
      if (!room) return
      if (!['canyon', 'frost', 'jungle'].includes(theme)) return reply(ack, 'Choose a valid arena.')
      room.state.theme = theme
      reply(ack)
      room.publish()
    })
    socket.on('mode', (mode, ack) => {
      const room = host(ack)
      if (!room) return
      if (mode !== 'teams' && mode !== 'ffa' && mode !== 'beast') return reply(ack, 'Choose a valid game mode.')
      if (room.state.mode !== mode) {
        const changeTarget = mode === 'beast' || room.state.mode === 'beast'
        room.state.mode = mode
        if (changeTarget) room.state.target = defaultTarget(room.state)
        room.state.players.forEach((p, i) => {
          p.team = mode === 'beast' || i % 2 === 0 ? 0 : 1
        })
      }
      reply(ack)
      room.publish()
    })
    socket.on('respawn', (enabled, ack) => {
      const room = host(ack)
      if (!room) return
      if (typeof enabled !== 'boolean') return reply(ack, 'Choose whether to respawn.')
      if (room.state.respawn !== enabled) {
        room.state.respawn = enabled
        room.state.target = defaultTarget(room.state)
      }
      reply(ack)
      room.publish()
    })
    socket.on('team', (team, ack) => {
      const guest = active.get(socket)
      if (!guest || guest.room.state.phase !== 'lobby' || guest.room.state.mode !== 'teams') {
        return reply(ack, 'Choose your team in the team lobby.')
      }
      if (team !== 0 && team !== 1) return reply(ack, 'Choose a valid team.')
      guest.player.team = team
      reply(ack)
      guest.room.publish()
    })
    socket.on('start', (ack) => {
      const room = host(ack, false)
      if (!room) return
      const { phase, players } = room.state
      if (phase !== 'lobby' && phase !== 'finished') return reply(ack, 'A match is already running.')
      if (room.state.mode !== 'beast' && players.length < 2)
        return reply(ack, 'Invite a friend or add a bot to start.')
      if (missingTeam(room.state)) return reply(ack, 'Both teams need at least one tank.')
      if (players.some((p) => !p.connected))
        return reply(ack, 'Wait for everyone to reconnect or remove offline tanks.')
      for (const guest of room.guests.values()) {
        if (!guest.confirmed) return reply(ack, 'Wait for everyone to finish joining.')
      }
      reply(ack)
      room.start()
    })
    socket.on('lobby', (ack) => {
      const room = host(ack, false)
      if (!room) return
      reply(ack)
      room.lobby()
    })
    socket.on('input', (raw) => {
      const guest = active.get(socket)
      if (guest) guest.room.keys(guest, raw)
    })
    socket.on('leave', (ack) => {
      const guest = active.get(socket)
      if (guest) forget(guest.room, guest.player.id)
      reply(ack)
    })
    socket.on('disconnect', () => {
      const guest = active.get(socket)
      if (!guest) return
      active.delete(socket)
      guest.socket = null
      // If the join reply never reached the tab, it has no token to rejoin.
      if (!guest.confirmed) return forget(guest.room, guest.player.id)
      guest.player.connected = false
      guest.room.resetKeys(guest.player.id)
      guest.expiry = setTimeout(() => forget(guest.room, guest.player.id), timing.graceMs)
      guest.room.publish()
    })
  }

  io.on('connection', connect)
  return () => {
    io.off('connection', connect)
    active.clear()
    for (const room of rooms.values()) {
      room.stop()
      for (const guest of room.guests.values()) if (guest.expiry) clearTimeout(guest.expiry)
    }
    rooms.clear()
  }
}
