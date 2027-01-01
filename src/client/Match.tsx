import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Crosshair,
  Menu,
  Monitor,
  RotateCcw,
  Shield,
  Signal,
  Timer,
  Trophy,
} from 'lucide-react'
import { COLORS, HEIGHT, MAX_SHOTS, WIDTH, type Frame, type Member, type Room } from '../shared/protocol.js'
import { drive, type Controls } from './controls.js'
import { frames, prediction, send, sendInput } from './network.js'
import { drawArena } from './arena.js'
import { FrameRate } from './frameRate.js'
import { countdownPosition } from './markers.js'
import { ShotKey } from './ShotKey.js'
import { tick, victory } from './sound.js'
import './match.css'

type Props = {
  room: Room
  me: Member
  offset: number
  ping?: number
  menu: () => void
  blocked: boolean
  controls: Controls
}

function renderBuffer(): Frame {
  return { tick: 0, tanks: [], shots: [], pickups: [] }
}

function interpolate(time: number, out: Frame): Frame | undefined {
  const { latest, previous } = frames
  if (!latest || !previous || latest.tick - previous.tick > 6) return latest
  const blend = Math.min(1, Math.max(0, ((time - frames.time) * 0.06) / (latest.tick - previous.tick)))
  if (blend >= 1) return latest
  const mix = (a: number, b: number) => a + (b - a) * blend
  out.tick = latest.tick
  out.pickups = latest.pickups
  out.tanks.length = latest.tanks.length
  for (let i = 0; i < latest.tanks.length; i++) {
    const t = latest.tanks[i]
    const p = previous.tanks[i]?.id === t.id ? previous.tanks[i] : previous.tanks.find((o) => o.id === t.id)
    out.tanks[i] =
      !p?.alive || !t.alive ? t : { ...t, x: mix(p.x, t.x), y: mix(p.y, t.y), angle: mix(p.angle, t.angle) }
  }

  // Shot IDs increase in spawn order. Expired shots leave gaps, never reorder the survivors.
  out.shots.length = latest.shots.length
  let j = 0
  for (let i = 0; i < latest.shots.length; i++) {
    const shot = latest.shots[i]
    while (j < previous.shots.length && previous.shots[j].id < shot.id) j++
    const old = previous.shots[j]
    const dest = out.shots[i] ?? (out.shots[i] = { ...shot })
    dest.id = shot.id
    dest.owner = shot.owner
    dest.vx = shot.vx
    dest.vy = shot.vy
    dest.x = old?.id === shot.id ? mix(old.x, shot.x) : shot.x
    dest.y = old?.id === shot.id ? mix(old.y, shot.y) : shot.y
  }
  return out
}

function countdownAt(room: Room, time: number, offset: number) {
  return room.phase === 'countdown'
    ? Math.max(1, Math.min(3, Math.ceil((room.endsAt - time - offset) / 1000)))
    : 0
}

// Only these simulation fields are shown in the React HUD. Positions and projectiles
// go straight to the canvas, without causing a scoreboard render.
function hudChanged(before: Frame | undefined, after: Frame | undefined, myId: string) {
  if (before === after) return false
  if (!before || !after || before.tanks.length !== after.tanks.length) return true
  if (Math.floor(before.tick / 60) !== Math.floor(after.tick / 60)) return true
  for (let i = 0; i < after.tanks.length; i++) {
    const a = before.tanks[i]
    const b = after.tanks[i]
    if (a.id !== b.id || a.alive !== b.alive) return true
    if (b.id === myId && (a.ammo !== b.ammo || a.power !== b.power)) return true
    if (b.id === 'beast' && a.power !== b.power) return true
  }
  return false
}

function winner(room: Room) {
  if (room.mode === 'beast' && room.winningTeam !== null) return room.winningTeam ? 'The Beast' : 'Your squad'
  if (room.winningTeam !== null) return room.winningTeam === 0 ? 'Blue team' : 'Red team'
  return room.winnerName ?? room.players.find((p) => p.id === room.winner)?.name
}
const format = (n: number) => Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0')
const teamName = (p: Member) => (p.team ? 'Red' : 'Blue')

export function Match({ room, me, offset, ping, menu, blocked, controls }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const current = useRef({ room, offset })
  current.current = { room, offset }
  const { phase, mode, round, target, respawn } = room
  const [hud, update] = useState(() => ({ time: Date.now(), frame: frames.latest }))
  const sampled = useRef(hud)
  const [goPosition, showGo] = useState<string>()
  const [predictedAmmo, setAmmo] = useState<number>()
  const [fps, setFps] = useState<number>()
  const previousPhase = useRef(phase)
  const teams = mode === 'teams',
    beast = mode === 'beast'
  const boss = hud.frame?.tanks.find((t) => t.id === 'beast')
  const countdown = phase === 'countdown'
  const finished = phase === 'finished'
  const seconds = countdownAt(room, hud.time, offset)
  const myTank = hud.frame?.tanks.find((t) => t.id === me.id)
  const clock = Math.max(0, (!beast && respawn ? 300 : 120) - Math.floor((hud.frame?.tick ?? 0) / 60))
  const lead = winner(room)
  const players = useMemo(
    () => room.players.slice().sort((a, b) => (teams ? a.team - b.team : 0) || b.score - a.score),
    [room.players, teams],
  )
  const aim = controls === 'mouse'

  useEffect(() => {
    const el = canvas.current!
    const ctx = el.getContext('2d', { alpha: false })!
    let raf = 0
    const resize = new ResizeObserver(() => {
      const scale = Math.min(2, Math.max(1, (el.clientWidth * devicePixelRatio) / WIDTH))
      el.width = Math.round(WIDTH * scale)
      el.height = Math.round(HEIGHT * scale)
      ctx.setTransform(el.width / WIDTH, 0, 0, el.height / HEIGHT, 0, 0)
    })
    resize.observe(el)
    // The renderer reads both the prior and current frames for its visual effects.
    // Alternate scratch buffers so neither the prior render nor a network packet is mutated.
    const buffers = [renderBuffer(), renderBuffer()]
    let next = 0
    let lastAmmo: number | undefined
    const rate = new FrameRate()
    const resetRate = () => {
      rate.reset()
      setFps(undefined)
    }
    document.addEventListener('visibilitychange', resetRate)
    const draw = (t: number) => {
      const now = performance.now()
      const view = interpolate(now, buffers[next])
      if (view) {
        const frame = prediction.draw(view, now)
        const ammo = frame === view ? undefined : frame.tanks.find((tank) => tank.id === me.id)?.ammo
        if (ammo !== lastAmmo) {
          lastAmmo = ammo
          setAmmo(ammo)
        }
        drawArena(
          ctx,
          current.current.room,
          frame,
          me.id,
          t,
          frames.focusTick,
          frame === view ? undefined : prediction.fireTime,
        )
        const sample = rate.sample(t)
        if (sample !== undefined) setFps(sample)
        next = 1 - next
      }
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    const timer = window.setInterval(() => {
      const { room, offset } = current.current
      const time = Date.now()
      const frame = frames.latest
      const prev = sampled.current
      if (
        hudChanged(prev.frame, frame, me.id) ||
        countdownAt(room, time, offset) !== countdownAt(room, prev.time, offset)
      ) {
        sampled.current = { time, frame }
        update(sampled.current)
      }
    }, 65)
    return () => {
      document.removeEventListener('visibilitychange', resetRate)
      resize.disconnect()
      cancelAnimationFrame(raf)
      clearInterval(timer)
    }
  }, [me.id])
  useEffect(() => {
    // Keep listening through the results banner so the next countdown receives
    // held controls, including any releases that happened between rounds.
    if (blocked || finished) return
    return drive(canvas.current!, controls, sendInput)
  }, [controls, blocked, finished])
  useEffect(() => {
    if (countdown) tick(false)
  }, [countdown, seconds])
  useEffect(() => {
    const starting = previousPhase.current === 'countdown' && phase === 'playing'
    previousPhase.current = phase
    if (finished) victory()
    if (starting) {
      tick(true)
      showGo(countdownPosition(frames.latest?.tanks.find((t) => t.id === me.id)))
      const id = setTimeout(() => showGo(undefined), 530)
      return () => clearTimeout(id)
    } else showGo(undefined)
  }, [phase, me.id])
  const taunt = myTank?.alive === false ? (respawn ? 'Respawning…' : 'Knocked out · Spectating') : ''
  return (
    <main className="match">
      <header className="matchTop">
        <img src="/logo.svg" alt="Bankshot" className="matchLogo" />
        <div className="objective">
          {beast ? (
            <>
              <b className="huntScore">
                Squad {room.scores[0]} – {room.scores[1]} Beast
              </b>
              <span>First to {target}</span>
              {boss && (
                <span className="beastPower" data-power={boss.power}>
                  {boss.power === 'shield' && <Shield size="1em" />}
                  {!boss.alive ? 'Defeated' : boss.power === 'shield' ? 'Shielded' : (boss.power ?? 'Exposed')}
                </span>
              )}
            </>
          ) : teams ? (
            <>
              <b className="blueScore">Blue {room.scores[0]}</b>
              <span>First to {target}</span>
              <b className="redScore">{room.scores[1]} Red</b>
            </>
          ) : (
            <>
              <b>{respawn ? 'Free for All' : 'Round ' + round}</b>
              <span>
                First to {target} {respawn ? 'kills' : 'wins'}
              </span>
            </>
          )}
        </div>
        <div className="clock">
          <div className="matchStats" role="group" aria-label="Your performance">
            <span title="Frames per second">
              <Monitor aria-hidden="true" />
              <b>{fps ?? '—'}</b> FPS
            </span>
            <span title="Ping to the game server">
              <Signal aria-hidden="true" />
              <b>{ping ?? '—'}</b> ms
            </span>
          </div>
          <Timer />
          {format(clock)}
          <button onClick={menu} className="icon" title="Match menu (Esc)" aria-label="Match menu">
            <Menu />
          </button>
        </div>
      </header>
      <div className="board">
        <canvas
          width={WIDTH}
          height={HEIGHT}
          ref={canvas}
          aria-label="Battle arena"
          style={{ cursor: aim ? 'crosshair' : 'default' }}
          onContextMenu={(e) => e.preventDefault()}
        />
        {(countdown || goPosition) && (
          <div
            className="countIn"
            key={seconds}
            style={{ top: countdown ? countdownPosition(myTank) : goPosition }}
          >
            <strong>{countdown ? seconds : 'GO!'}</strong>
            {countdown && (
              <span>
                {beast ? (
                  'Destroy the Beast · First to ' + target
                ) : (
                  <>
                    {teams ? teamName(me) + ' team' : me.name} ·{' '}
                    {respawn
                      ? 'First to ' + target + ' kills'
                      : 'Last ' + (teams ? 'team' : 'tank') + ' standing'}
                  </>
                )}
              </span>
            )}
          </div>
        )}
        {phase === 'roundEnd' && (
          <div className="resultStrip">{lead ? lead + ' wins the round!' : 'Round drawn'}</div>
        )}
        {finished && (
          <div className="endOverlay">
            <section className="panel finalCard">
              <Trophy className="trophy" size={60} />
              <h2>{lead ? lead + ' wins!' : 'Draw!'}</h2>
              <p>
                {beast
                  ? 'Squad ' + room.scores[0] + ' – ' + room.scores[1] + ' Beast'
                  : teams
                    ? 'Blue ' + room.scores[0] + '  –  ' + room.scores[1] + ' Red'
                    : (room.finalScore ?? players[0].score) + ' ' + (respawn ? 'kills' : 'round wins')}
              </p>
              {me.id === room.host ? (
                <>
                  <button onClick={() => send('start')} className="big gold">
                    <RotateCcw />
                    Play again
                  </button>
                  <button className="small" onClick={() => send('lobby')}>
                    Back to lobby
                  </button>
                </>
              ) : (
                <p>Waiting for the host…</p>
              )}
            </section>
          </div>
        )}
      </div>
      <section className="scoreboard" aria-label="Scoreboard">
        {players.map((p) => {
          const dead = !hud.frame?.tanks.find((t) => t.id === p.id)?.alive
          return (
            <div
              key={p.id}
              title={p.name + ' · ' + p.score}
              className={
                'score ' +
                (me.id === p.id ? 'self ' : '') +
                (teams ? 'team' + p.team : '') +
                (dead && !finished ? ' out' : '')
              }
            >
              <i style={{ backgroundColor: COLORS[p.color] }} />
              <span>{me.id === p.id ? 'You' : p.name}</span>
              <b>{beast ? (dead ? '×' : '✓') : p.score}</b>
            </div>
          )
        })}
      </section>
      <div className="matchBottom">
        <div className="ammo">
          {Array.from({ length: MAX_SHOTS }, (_, i) => (
            <i key={i} className={i < (predictedAmmo ?? myTank?.ammo ?? 0) ? 'loaded' : ''} />
          ))}
          {myTank?.power || ''}
        </div>
        <div className="tip">
          {countdown ? (
            <ShotKey allies={teams || beast} />
          ) : phase === 'playing' && taunt ? (
            <strong>{taunt}</strong>
          ) : aim ? (
            'Point to turn  ·  Right click to drive  ·  Left click to fire'
          ) : (
            (controls === 'wasd' ? 'W S  drive  ·  A D  turn' : '↑ ↓  drive  ·  ← →  turn') +
            '  ·  Space to fire'
          )}
        </div>
        <div className="modeText">{beast ? 'Beast Hunt' : teams ? teamName(me) + ' team' : 'Free for All'}</div>
      </div>
      <div className="touchControls">
        <button data-drive="left" aria-label="Turn left">
          <ArrowLeft />
        </button>
        <button data-drive="right" aria-label="Turn right">
          <ArrowRight />
        </button>
        <button data-drive="down" aria-label="Reverse">
          <ArrowDown />
        </button>
        <button data-drive="up" aria-label="Drive forward">
          <ArrowUp />
        </button>
        <button className="gold" data-drive="fire" aria-label="Fire">
          <Crosshair />
        </button>
      </div>
    </main>
  )
}
