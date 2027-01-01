import { Keyboard, Move, Mouse } from 'lucide-react'
import { HEIGHT, WIDTH, idle, type Input } from '../shared/protocol.js'

export type Controls = 'wasd' | 'arrows' | 'mouse'
export function ControlPicker({ value, choose }: { value: Controls; choose: (v: Controls) => void }) {
  return (
    <div className="options controls" role="group" aria-label="Controls">
      <button type="button" aria-pressed={value === 'wasd'} onClick={() => choose('wasd')}>
        <Keyboard />
        WASD
      </button>
      <button type="button" aria-pressed={value === 'arrows'} onClick={() => choose('arrows')}>
        <Move />
        Arrows
      </button>
      <button type="button" aria-pressed={value === 'mouse'} onClick={() => choose('mouse')}>
        <Mouse />
        Mouse
      </button>
    </div>
  )
}

type Button = Exclude<keyof Input, 'aim'>
const bindings: Record<string, Button> = {
  KeyW: 'up',
  KeyS: 'down',
  KeyA: 'left',
  KeyD: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Space: 'fire',
}
export function drive(canvas: HTMLCanvasElement, mode: Controls, sendInput: (input: Input) => void) {
  let keys: Input = idle()
  const touches = new Map<number, Button>()
  let arenaPointer: number | undefined
  let changed = false
  let mouseFire = false,
    space = false
  const flush = () => {
    if (touches.size) {
      const combined = { ...keys }
      for (const button of touches.values()) combined[button] = true
      sendInput(combined)
    } else sendInput(keys)
    changed = false
  }
  const stop = () => {
    keys = idle()
    touches.clear()
    arenaPointer = undefined
    mouseFire = space = false
    flush()
  }
  const key = (e: KeyboardEvent) => {
    const name = bindings[e.code]
    if (!name || (e.type === 'keydown' && (e.ctrlKey || e.altKey || e.metaKey))) return
    if (name !== 'fire' && (mode === 'mouse' || e.code.startsWith('Key') !== (mode === 'wasd'))) return
    if (e.type === 'keyup' && !(name === 'fire' ? space : keys[name])) return
    e.preventDefault()
    if (e.repeat) return
    if (name === 'fire') {
      space = e.type === 'keydown'
      keys.fire = space || mouseFire
    } else keys[name] = e.type === 'keydown'
    flush()
  }
  const point = (e: PointerEvent) => {
    if (mode !== 'mouse' || touches.size) return
    const rect = canvas.getBoundingClientRect()
    keys.aim = {
      x: ((e.clientX - rect.left) * WIDTH) / rect.width,
      y: ((e.clientY - rect.top) * HEIGHT) / rect.height,
    }
    changed = true
  }
  const press = (e: PointerEvent) => {
    if (mode !== 'mouse') return
    if (e.type === 'pointerdown' && arenaPointer === undefined) {
      canvas.setPointerCapture(e.pointerId)
      arenaPointer = e.pointerId
    }
    if (arenaPointer !== e.pointerId) return
    if (e.type === 'pointerup') arenaPointer = undefined
    keys.up = !!(e.buttons & 2)
    keys.down = !!(e.buttons & 4)
    mouseFire = !!(e.buttons & 1)
    keys.fire = mouseFire || space
    point(e)
    flush()
    e.preventDefault()
  }
  const cancel = (e: PointerEvent) => {
    if (e.pointerId !== arenaPointer) return
    arenaPointer = undefined
    keys.up = keys.down = mouseFire = false
    keys.fire = space
    keys.aim = undefined
    flush()
  }
  // Extra mouse buttons arrive as moves, but a drag started off-canvas is not a command.
  const move = (e: PointerEvent) => {
    if (arenaPointer !== e.pointerId) {
      if (arenaPointer === undefined && !e.buttons) point(e)
      return
    }
    if (
      mode === 'mouse' &&
      (mouseFire !== !!(e.buttons & 1) || keys.up !== !!(e.buttons & 2) || keys.down !== !!(e.buttons & 4))
    )
      press(e)
    else point(e)
  }
  const touch = (e: PointerEvent) => {
    const target = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-drive]')
    const binding = target?.dataset.drive as Button | undefined
    if (!target || !binding) return
    if (e.type === 'pointerdown') {
      target.setPointerCapture(e.pointerId)
      touches.set(e.pointerId, binding)
      keys.aim = undefined
    } else if (!touches.delete(e.pointerId)) return
    flush()
    e.preventDefault()
  }
  window.addEventListener('blur', stop)
  document.addEventListener('visibilitychange', stop)
  window.addEventListener('keydown', key)
  window.addEventListener('keyup', key)
  canvas.addEventListener('pointermove', move)
  canvas.addEventListener('pointerdown', press)
  canvas.addEventListener('pointerup', press)
  canvas.addEventListener('pointercancel', cancel)
  canvas.addEventListener('lostpointercapture', cancel)
  const events = ['pointerdown', 'pointerup', 'pointercancel', 'lostpointercapture'] as const
  for (const name of events) window.addEventListener(name, touch)
  const heart = window.setInterval(flush, 240)
  const timer = window.setInterval(() => {
    if (changed) flush()
  }, 32)
  return () => {
    window.clearInterval(heart)
    window.clearInterval(timer)
    window.removeEventListener('blur', stop)
    document.removeEventListener('visibilitychange', stop)
    window.removeEventListener('keydown', key)
    window.removeEventListener('keyup', key)
    canvas.removeEventListener('pointermove', move)
    canvas.removeEventListener('pointerdown', press)
    canvas.removeEventListener('pointerup', press)
    canvas.removeEventListener('pointercancel', cancel)
    canvas.removeEventListener('lostpointercapture', cancel)
    for (const name of events) window.removeEventListener(name, touch)
    stop()
  }
}
