import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Copy,
  Crown,
  Dices,
  DoorOpen,
  Gamepad2,
  Link,
  LogIn,
  LogOut,
  Maximize,
  Minimize,
  Pencil,
  Play,
  Plus,
  Shield,
  Signal,
  Swords,
  UserRound,
  Users,
  Volume2,
  VolumeX,
  WifiOff,
  X,
  Zap,
  ChevronsUp,
  type LucideIcon,
} from 'lucide-react'
import {
  COLORS,
  MAX_PLAYERS,
  MODELS,
  type Member,
  type Profile,
  type Room,
  type Theme,
} from '../shared/protocol.js'
import { useNetwork, send, notify, inviteCode } from './network.js'
import { resolveInviteOrigin } from './invite.js'
import { setMuted } from './sound.js'
import { ControlPicker, type Controls } from './controls.js'
import { Match } from './Match.js'
import { ShotKey } from './ShotKey.js'
import '@fontsource-variable/nunito'
import '@fontsource/lilita-one/latin-400.css'
import './style.css'

const colorNames = ['Gold', 'Red', 'Sky', 'Green', 'Violet', 'Pink', 'Mint', 'Orange', 'Indigo', 'White']
const swatches = [1, 7, 0, 3, 6, 2, 8, 4, 5, 9]
const arenas: Record<Theme, string> = { canyon: 'Canyon', frost: 'Frostbite', jungle: 'Wildwood' }
const names = [
  'Maverick',
  'Bandit',
  'Wrecking Ball',
  'Blaster',
  'Hotshot',
  'Ricochet',
  'Tater Tank',
  'Ranger',
  'Top Gear',
  'Boombox',
  'Rebel',
  'Dynamo',
  'Havoc',
  'Ace',
  'Flashbang',
  'Dusty',
  'Jet',
  'Tank Sinatra',
]
const randomName = (last = '') => {
  const pool = names.filter((n) => n !== last)
  return pool[Math.floor(Math.random() * pool.length)]
}
const enterProfile: Profile = { name: randomName(), color: 1, model: 0 }
const Logo = () => <img className="logo" src="/logo.svg" alt="Bankshot" draggable="false" />

function Mini({ profile }: { profile: Profile }) {
  const dual = profile.model === 2
  return (
    <svg
      viewBox="0 0 60 44"
      className="mini"
      fill={COLORS[profile.color]}
      stroke="#13223b"
      strokeWidth="3.2"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect x="3" y="22" width="48" height="18" rx="9" fill="#4a5871" />
      <path d="M3 28v-5l6-4h3l3-12h21l5 12h4l6 4v5z" />
      <path d="M35 11h21v7H35z" fill="#79889a" transform={profile.model === 1 ? 'scale(1.04 1)' : ''} />
      {dual && <path d="M31 5h21v6H31z" fill="#79889a" />}
      <path d="M19 11h9l-3 4h-9z" fill="white" stroke="none" />
      <path d="M13 34h30" strokeWidth="4" strokeDasharray="1 8" strokeLinecap="round" />
    </svg>
  )
}

function TankView({ profile, set }: { profile: Profile; set: (p: Profile) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const stage = useRef<ReturnType<typeof import('./tank.js').garage> | null>(null)
  const [fallback, setFallback] = useState(false)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    let active = true
    import('./tank.js')
      .then(({ garage }) => {
        if (!active) return
        stage.current = garage(canvas.current!)
        setLoaded(true)
      })
      .catch(() => {
        if (active) setFallback(true)
      })
    return () => {
      active = false
      stage.current?.destroy()
      stage.current = null
    }
  }, [])
  useEffect(() => {
    stage.current?.set(profile.model, profile.color)
  }, [profile.model, profile.color, loaded])
  const cycle = (by: number) => set({ ...profile, model: (profile.model + by + MODELS.length) % MODELS.length })
  return (
    <section className="showroom" aria-label="Choose a tank model">
      <div className="stage">
        {fallback ? (
          <Mini profile={profile} />
        ) : (
          <canvas
            ref={canvas}
            className={loaded ? 'ready' : ''}
            aria-label={MODELS[profile.model] + ' tank, drag to rotate'}
          />
        )}
      </div>
      <div className="carousel">
        <button type="button" className="icon round" aria-label="Previous tank" onClick={() => cycle(-1)}>
          <ChevronLeft />
        </button>
        <div className="model" aria-live="polite">
          {MODELS[profile.model]}
          <div className="dots">
            {MODELS.map((name, i) => (
              <i key={name} className={i === profile.model ? 'active' : ''} />
            ))}
          </div>
        </div>
        <button type="button" className="icon round" aria-label="Next tank" onClick={() => cycle(1)}>
          <ChevronRight />
        </button>
      </div>
    </section>
  )
}

type ScreenProps = {
  me?: Member
  room?: Room
  done: () => void
  controls: Controls
  choose: (v: Controls) => void
}
function Setup({ me, room, done, controls, choose }: ScreenProps) {
  const [profile, set] = useState<Profile>(
    me ? { name: me.name, color: me.color, model: me.model } : enterProfile,
  )
  const [joining, setJoining] = useState(Boolean(inviteCode && location.search && !me))
  const [code, setCode] = useState(inviteCode || '')
  const name = useRef<HTMLInputElement>(null)
  const { busy } = useNetwork()
  const submit = async () => {
    if (!profile.name.trim()) {
      name.current?.focus()
      notify('Give your tank a name first.')
      return
    }
    const sent = me
      ? await send('edit', profile)
      : joining
        ? await send('join', code.trim(), profile)
        : await send('create', profile)
    if (sent) {
      Object.assign(enterProfile, profile)
      done()
    }
  }
  return (
    <main className={'setup ' + (me ? 'editing' : '')}>
      <Logo />
      <div className="garage">
        <TankView profile={profile} set={set} />
        <form
          className="panel setupCard"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <label htmlFor="name">Tank name</label>
          <div className="fieldRow">
            <div className="textField">
              <UserRound size={22} strokeWidth={3} />
              <input
                id="name"
                ref={name}
                autoComplete="off"
                spellCheck={false}
                placeholder="Enter a name"
                maxLength={16}
                value={profile.name}
                onFocus={(e) => e.target.select()}
                onChange={(e) => set({ ...profile, name: e.target.value })}
              />
            </div>
            <button
              type="button"
              className="icon dice"
              title="Random name"
              aria-label="Random name"
              onClick={() => set({ ...profile, name: randomName(profile.name) })}
            >
              <Dices />
            </button>
          </div>
          <div className="fieldLabel" id="colorLabel">
            Tank color
          </div>
          <div className="palette" role="group" aria-labelledby="colorLabel">
            {swatches.map((i) => {
              const taken = room?.players.some((p) => p.id !== me?.id && p.color === i)
              return (
                <button
                  type="button"
                  key={i}
                  style={{ backgroundColor: COLORS[i] }}
                  disabled={taken}
                  aria-label={colorNames[i]}
                  title={colorNames[i] + (taken ? ' (in use)' : '')}
                  aria-pressed={i === profile.color}
                  onClick={() => set({ ...profile, color: i })}
                >
                  {i === profile.color ? <Check strokeWidth={4} /> : taken ? <X /> : null}
                </button>
              )
            })}
          </div>
          <div className="fieldLabel" id="controlsLabel">
            Controls
          </div>
          <ControlPicker value={controls} choose={choose} />
          <div className="dashes" />
          {joining && (
            <div className="joinField">
              <label htmlFor="code">Room code</label>
              <input
                id="code"
                className="codeInput"
                placeholder="ABCDE"
                autoFocus={!code}
                autoComplete="off"
                value={code}
                onChange={(e) =>
                  setCode(
                    e.target.value
                      .toUpperCase()
                      .replace(/[^A-Z0-9]/g, '')
                      .slice(0, 5),
                  )
                }
              />
            </div>
          )}
          <div className="actions">
            {me || joining ? (
              <>
                <button
                  className={'big ' + (joining ? 'blue' : 'gold')}
                  disabled={busy || (joining && code.length !== 5)}
                  type="submit"
                >
                  {me ? <Check /> : <LogIn />}
                  {me ? 'Save tank' : 'Join room'}
                </button>
                <button className="back" type="button" onClick={() => (me ? done() : setJoining(false))}>
                  <ArrowLeft size={18} /> {me ? 'Cancel' : 'Back'}
                </button>
              </>
            ) : (
              <>
                <button disabled={busy} className="big gold" type="submit">
                  <Plus />
                  Create room
                </button>
                <button className="big blue" type="button" onClick={() => setJoining(true)}>
                  <LogIn />
                  Join room
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </main>
  )
}

function Lobby({ me, room, edit, leave }: { me: Member; room: Room; edit: () => void; leave: () => void }) {
  const { busy, connected } = useNetwork()
  const pending = busy || !connected
  const host = me.id === room.host,
    teams = room.mode === 'teams',
    full = room.players.length === MAX_PLAYERS,
    beast = room.mode === 'beast'
  const blue = room.players.filter((p) => p.team === 0).length
  const red = room.players.length - blue
  const gap = Math.abs(blue - red)
  const [findingAddress, setFindingAddress] = useState(false)
  const [manualCopy, setManualCopy] = useState('')
  async function copyInvite() {
    setManualCopy('')
    setFindingAddress(true)
    const origin = await resolveInviteOrigin(location.origin)
    setFindingAddress(false)
    if (!origin) {
      notify('No network address yet. Try again or open the game using the host’s network address.')
      return
    }
    await copy(origin + '/?room=' + room.code)
  }
  async function copy(value: string) {
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(value)
      else {
        const field = document.createElement('textarea')
        field.value = value
        field.style.position = 'fixed'
        document.body.append(field)
        field.select()
        try {
          if (!document.execCommand('copy')) throw Error()
        } finally {
          field.remove()
        }
      }
      setManualCopy('')
      notify(value === room.code ? 'Room code copied!' : 'Invite link copied!')
    } catch {
      setManualCopy(value)
    }
  }
  const need =
    !beast && room.players.length < 2
      ? 'Invite a friend or add a bot to start.'
      : teams && room.players.every((p) => p.team === me.team)
        ? 'Both teams need a player.'
        : room.players.some((p) => !p.connected)
          ? 'Waiting for a player to reconnect…'
          : ''
  return (
    <main className="lobby" aria-busy={busy}>
      <Logo />
      <div className="lobbyGrid">
        <div className="panel roster">
          <div className="invite">
            <div>
              <span>Room code</span>
              <button className="roomCode" title="Copy code" onClick={() => copy(room.code)}>
                {room.code}
                <Copy size={19} />
              </button>
            </div>
            <button className="small blue" disabled={findingAddress} onClick={copyInvite}>
              <Link />
              {findingAddress ? 'Finding link…' : 'Copy invite'}
            </button>
          </div>
          {manualCopy && (
            <input
              key={manualCopy}
              className="reveal"
              readOnly
              value={manualCopy}
              aria-label={manualCopy === room.code ? 'Room code' : 'Room invite link'}
              onFocus={(e) => e.target.select()}
              autoFocus
            />
          )}
          <div className="rosterHead">
            <h2>
              <Users /> Players{' '}
              <em>
                {room.players.length}/{MAX_PLAYERS}
              </em>
            </h2>
            {host && !full && (
              <button className="textAction" disabled={pending} onClick={() => send('bot')}>
                <Bot />
                Add bot
              </button>
            )}
          </div>
          {teams && (
            <div className="teamSizes">
              <span className="blueScore">Blue {blue}</span>
              <b>vs</b>
              <span className="redScore">{red} Red</span>
              {host && gap > 0 && !full && (
                <button
                  className="textAction"
                  disabled={pending || gap + room.players.length > MAX_PLAYERS}
                  onClick={() => send('balance')}
                  title={
                    gap + room.players.length > MAX_PLAYERS
                      ? 'Switch players to make room'
                      : 'Add ' + gap + ' to ' + (blue < red ? 'blue' : 'red')
                  }
                >
                  <Bot />
                  Balance teams (+{gap})
                </button>
              )}
            </div>
          )}
          <div className={'rosterList' + (room.players.length > 5 ? ' many' : '')}>
            {room.players.map((p) => (
              <div
                className={'player' + (p.id === me.id ? ' own' : '') + (teams ? ' team' + p.team : '')}
                key={p.id}
                title={p.name}
              >
                <Mini profile={p} />
                <div className="handle">
                  <strong>{p.name}</strong>
                  <span>
                    {p.id === me.id
                      ? 'You'
                      : p.bot
                        ? 'Bot'
                        : !p.connected
                          ? 'Offline'
                          : teams
                            ? ''
                            : MODELS[p.model]}
                    {teams && p.connected
                      ? (p.id === me.id || p.bot ? ' · ' : '') + (p.team ? 'Red' : 'Blue')
                      : ''}
                  </span>
                </div>
                {room.host === p.id && <Crown className="crown" aria-label="Host" />}
                {me.id === p.id ? (
                  <button disabled={pending} onClick={edit} title="Edit tank" aria-label="Edit tank">
                    <Pencil size={17} />
                  </button>
                ) : (
                  host && (
                    <button
                      disabled={pending}
                      onClick={() => send('kick', p.id)}
                      title={'Remove ' + p.name}
                      aria-label={'Remove ' + p.name}
                    >
                      <X size={18} />
                    </button>
                  )
                )}
              </div>
            ))}
            {room.players.length === 1 && (
              <div className="waiting">
                <Users size={40} />
                {beast ? 'Play solo or invite your squad.' : 'Waiting for players…'}
              </div>
            )}
          </div>
          <div className="rosterFoot">
            <button className="back" disabled={pending} onClick={leave}>
              <LogOut size={17} />
              Leave room
            </button>
            {teams && (
              <button
                className="textAction"
                disabled={pending}
                onClick={() => send('team', me.team === 0 ? 1 : 0)}
              >
                Switch to {me.team ? 'blue' : 'red'} <ArrowRight />
              </button>
            )}
          </div>
        </div>
        <div className="panel settings">
          <h2>
            <Swords />
            Match settings
          </h2>
          <fieldset disabled={!host || pending}>
            <legend>Game mode</legend>
            <div className="options gameModes">
              <button aria-pressed={room.mode === 'ffa'} onClick={() => send('mode', 'ffa')}>
                Free for All
              </button>
              <button aria-pressed={teams} onClick={() => send('mode', 'teams')}>
                Team Deathmatch
              </button>
              <button aria-pressed={beast} onClick={() => send('mode', 'beast')}>
                Beast Hunt
              </button>
            </div>
          </fieldset>
          <fieldset disabled={!host || pending}>
            <legend>Environment</legend>
            <div className="maps">
              {(Object.keys(arenas) as Theme[]).map((theme) => (
                <button
                  key={theme}
                  style={{ backgroundImage: 'url(/' + theme + '.png)' }}
                  aria-pressed={room.theme === theme}
                  onClick={() => send('theme', theme)}
                >
                  <span>{arenas[theme]}</span>
                </button>
              ))}
            </div>
          </fieldset>
          <div className="settingLine">
            <span>Respawn</span>
            <button
              role="switch"
              aria-checked={room.respawn}
              aria-label="Respawn"
              disabled={!host || pending}
              onClick={() => send('respawn', !room.respawn)}
            >
              {room.respawn ? 'On' : 'Off'}
              <i />
            </button>
          </div>
          <div className="settingLine">
            <span>{!beast && room.respawn ? 'Kills to win' : 'Rounds to win'}</span>
            <div className="options">
              {(beast ? [1, 3, 5] : room.respawn ? [5, 10, 20] : [3, 5, 10]).map((n) => (
                <button
                  key={n}
                  disabled={!host || pending}
                  aria-pressed={room.target === n}
                  onClick={() => send('target', n)}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>
          <div className="startArea">
            {host ? (
              <>
                <small>
                  {need ||
                    (beast
                      ? 'Defeat the Beast in 2 minutes.'
                      : room.respawn
                        ? 'Respawn 2 seconds after getting hit.'
                        : 'Last ' + (teams ? 'team' : 'tank') + ' standing wins the round.')}
                </small>
                <button className="big gold" disabled={pending || !!need} onClick={() => send('start')}>
                  <Play fill="currentColor" />
                  Start match
                </button>
              </>
            ) : (
              <div className="waitingHost">
                {beast ? 'All tanks vs. the Beast! ' : ''}Waiting for the host to start…
              </div>
            )}
          </div>
        </div>
      </div>
    </main>
  )
}

function Modal({ close, children, notice }: { close: () => void; children: ReactNode; notice: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      className="panel modal"
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <section>
        <button className="icon close" aria-label="Close" onClick={close}>
          <X />
        </button>
        {children}
      </section>
      {notice}
    </dialog>
  )
}

function Help() {
  return (
    <>
      <h2>
        <Gamepad2 /> How to play
      </h2>
      <p>
        Create a room and send the invite link to your colleagues. Everyone picks their own controls. The host
        can add bots and start the match.
      </p>
      <p>
        Look for the gold <b>YOU</b> pointer when you spawn. One hit knocks you out. Dodge red diamonds and your
        own gold ricochets. Cyan rings pass through you.
      </p>
      <ShotKey />
      <div className="keyHelp">
        <div>
          <kbd>W</kbd>
          <kbd>S</kbd> or <kbd>↑</kbd>
          <kbd>↓</kbd>
          <b>Drive / reverse</b>
        </div>
        <div>
          <kbd>A</kbd>
          <kbd>D</kbd> or <kbd>←</kbd>
          <kbd>→</kbd>
          <b>Turn left / right</b>
        </div>
        <div>
          <kbd>Mouse</kbd>
          <b>Point to turn</b>
        </div>
        <div>
          <kbd>Right click</kbd>
          <b>Drive toward pointer</b>
        </div>
        <div>
          <kbd>Middle click</kbd>
          <b>Reverse</b>
        </div>
        <div>
          <kbd>Left click</kbd> or <kbd>Space</kbd>
          <b>Hold to fire</b>
        </div>
      </div>
      <p>Each tank has five shells. They reload when they hit a tank or expire after four seconds.</p>
      <h3>Power-ups</h3>
      {(
        [
          [Shield, 'Block one hit'],
          [ChevronsUp, 'Triple shot'],
          [Zap, 'Speed boost'],
        ] as [LucideIcon, string][]
      ).map(([Icon, tip]) => (
        <span key={tip} className="perk">
          <Icon size={19} />
          {tip}
        </span>
      ))}
      <h3>Beast Hunt</h3>
      <p>
        One hit takes down the Beast. Its shield blocks one shot, so follow up before it recharges. Your squad
        has two minutes to win.
      </p>
      <h3>Free for All &amp; Team Deathmatch</h3>
      <p>
        Play solo or on a team. Allies are safe from your shots. With respawn off, win rounds by being the last
        tank or team standing. With respawn on, earn a point for each enemy you knock out.
      </p>
    </>
  )
}

export function App() {
  const { room, session, connected, busy, ping, note, offset } = useNetwork()
  const me = room?.players.find((p) => p.id === session?.id)
  const active = !!room && !!me && room.phase !== 'lobby'
  const [inputMode, choose] = useState<Controls>(() => {
    try {
      const stored = sessionStorage.getItem('bankshot.controls')
      if (stored === 'mouse' || stored === 'arrows') return stored
    } catch {
      /* Controls remain usable when tab storage is unavailable. */
    }
    return 'wasd'
  })
  useEffect(() => {
    try {
      sessionStorage.setItem('bankshot.controls', inputMode)
    } catch {
      /* Tab storage disabled. */
    }
  }, [inputMode])
  const [edit, setEdit] = useState(false)
  const [muted, mute] = useState(false)
  const [fullscreen, setFull] = useState(!!document.fullscreenElement)
  const [modal, show] = useState<'help' | 'leave' | 'menu' | null>(null)
  const [backdrop, change] = useState<Theme>('canyon')
  const theme = room?.theme ?? 'canyon'
  useEffect(() => {
    const img = new Image()
    img.onload = () => change(theme)
    img.src = '/' + theme + '.png'
    return () => {
      img.onload = null
    }
  }, [theme])
  useEffect(() => {
    setEdit(false)
    show(null)
  }, [room?.code, active])
  useEffect(() => {
    const update = () => setFull(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', update)
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !active || document.fullscreenElement) return
      // A fresh press can dismiss an open dialog. Don't let the opening press
      // or its auto-repeat cancel the dialog that React just mounted.
      if (modal && !e.repeat) return
      e.preventDefault()
      if (!e.repeat) show('menu')
    }
    window.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('fullscreenchange', update)
      window.removeEventListener('keydown', escape)
    }
  }, [active, modal])
  const expand = async () => {
    try {
      if (fullscreen) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch {
      notify('Use your browser’s fullscreen shortcut instead.')
    }
  }
  const close = () => show(null)
  const notice = (note || (!connected && session)) && (
    <div className="toast" role="status">
      {note || 'Reconnecting…'}
    </div>
  )
  const controls = (
    <>
      <button
        className="icon"
        title={muted ? 'Enable sound' : 'Mute sound'}
        aria-label={muted ? 'Enable sound' : 'Mute sound'}
        onClick={() => {
          mute(!muted)
          setMuted(!muted)
        }}
      >
        {muted ? <VolumeX /> : <Volume2 />}
      </button>
      {document.fullscreenEnabled && (
        <button className="icon" title="Fullscreen" aria-label="Fullscreen" onClick={expand}>
          {fullscreen ? <Minimize /> : <Maximize />}
        </button>
      )}
    </>
  )
  return (
    <div
      className={'app' + (active ? ' playing' : '')}
      style={{ backgroundImage: 'url(/' + backdrop + '.png)' }}
    >
      {!active && (
        <>
          <div className="tools">{controls}</div>
          <button className="how small" onClick={() => show('help')}>
            <CircleHelp /> How to play
          </button>
          <div className="status">
            {connected ? (
              <>
                <Signal /> {ping ?? '—'} ms
              </>
            ) : (
              <>
                <WifiOff />
                Connecting…
              </>
            )}
          </div>
        </>
      )}
      {room && me && active ? (
        <Match
          controls={inputMode}
          room={room}
          me={me}
          offset={offset}
          ping={ping}
          menu={() => show('menu')}
          blocked={!!modal}
        />
      ) : room && me && !edit ? (
        <Lobby room={room} me={me} leave={() => show('leave')} edit={() => setEdit(true)} />
      ) : (
        <Setup controls={inputMode} choose={choose} me={me} room={room} done={() => setEdit(false)} />
      )}
      {modal ? (
        <Modal close={close} notice={notice}>
          {modal === 'help' ? (
            <Help />
          ) : modal === 'leave' ? (
            <>
              <h2>Leave room?</h2>
              <p>
                {room?.host === me?.id
                  ? 'Hosting passes to the next player. An empty room closes automatically.'
                  : 'Your tank will be removed from this room.'}
              </p>
              <button className="big red" disabled={busy || !connected} onClick={() => send('leave')}>
                <LogOut />
                Leave room
              </button>
              <button className="back" onClick={close}>
                Cancel
              </button>
            </>
          ) : (
            <>
              <h2>Match menu</h2>
              <p>The game is still running.</p>
              <ControlPicker value={inputMode} choose={choose} />
              <div className="menuTools">
                {controls}
                <button className="small" onClick={() => show('help')}>
                  <CircleHelp />
                  How to play
                </button>
              </div>
              <button className="big gold" onClick={close}>
                <Play />
                Keep playing
              </button>
              {room?.host === me?.id && (
                <button className="small" disabled={busy || !connected} onClick={() => send('lobby')}>
                  End match for everyone
                </button>
              )}
              <button className="back" onClick={() => show('leave')}>
                <DoorOpen size={18} /> Leave room
              </button>
            </>
          )}
        </Modal>
      ) : (
        notice
      )}
    </div>
  )
}
