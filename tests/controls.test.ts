import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { drive } from '../src/client/controls.js'
import type { Input } from '../src/shared/protocol.js'

function fakeWindow(t: TestContext) {
  const target = Object.assign(new EventTarget(), { setInterval, clearInterval, setTimeout, clearTimeout })
  Object.assign(globalThis, { window: target, document: new EventTarget() })
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window')
    Reflect.deleteProperty(globalThis, 'document')
  })
  return target
}

test('modified key releases stop movement and fire without activating shortcuts', (t) => {
  const target = fakeWindow(t)
  for (const [mode, code, action] of [
    ['wasd', 'KeyW', 'up'],
    ['arrows', 'ArrowLeft', 'left'],
    ['mouse', 'Space', 'fire'],
  ] as const) {
    const sent: Input[] = []
    const stop = drive(new EventTarget() as HTMLCanvasElement, mode, (input) => sent.push({ ...input }))
    const key = (type: string, modifier?: string) =>
      target.dispatchEvent(
        Object.assign(new Event(type, { cancelable: true }), { code }, modifier && { [modifier]: true }),
      )
    try {
      for (const modifier of ['ctrlKey', 'altKey', 'metaKey']) {
        sent.length = 0
        key('keydown', modifier)
        key('keyup', modifier)
        assert.equal(sent.length, 0)
        key('keydown')
        key('keyup', modifier)
        assert.deepEqual(
          sent.map((input) => input[action]),
          [true, false],
        )
      }
    } finally {
      stop()
    }
  }
})

function pointerSetup(t: TestContext) {
  t.after(() => stop())
  const target = fakeWindow(t)
  const canvas = Object.assign(new EventTarget(), {
    setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 640 }),
  })
  const sent: Input[] = []
  const stop = drive(canvas as unknown as HTMLCanvasElement, 'mouse', (input) => sent.push({ ...input }))
  function pointer(type: string, buttons: number, pointerId = 1) {
    canvas.dispatchEvent(Object.assign(new Event(type), { buttons, pointerId, clientX: 100, clientY: 200 }))
  }
  function touch(type: string, binding: string, pointerId = 2) {
    Object.assign(target, { closest: () => ({ dataset: { drive: binding }, setPointerCapture() {} }) })
    target.dispatchEvent(Object.assign(new Event(type), { pointerId }))
  }
  return { sent, pointer, touch }
}

test('only mouse drags that start in the arena can drive or fire', (t) => {
  const { sent, pointer } = pointerSetup(t)
  for (const buttons of [1, 2, 4]) pointer('pointermove', buttons)
  assert.ok(sent.every((input) => !input.fire && !input.up && !input.down))
  pointer('pointerdown', 2)
  pointer('pointermove', 3)
  assert.ok(sent.at(-1)?.up && sent.at(-1)?.fire)
  pointer('pointermove', 1)
  assert.ok(!sent.at(-1)?.up && sent.at(-1)?.fire)
  pointer('pointerup', 0)
  assert.equal(sent.at(-1)?.fire, false)
  pointer('pointerdown', 1)
  pointer('lostpointercapture', 0)
  assert.equal(sent.at(-1)?.fire, false)
})

test('touch controls take over mouse aim and preserve simultaneous inputs', (t) => {
  const { sent, pointer, touch } = pointerSetup(t)
  pointer('pointerdown', 1)
  pointer('pointerup', 0)
  assert.ok(sent.at(-1)?.aim)
  touch('pointerdown', 'left')
  assert.equal(sent.at(-1)?.aim, undefined)
  assert.equal(sent.at(-1)?.left, true)
  pointer('pointermove', 0)
  touch('pointerdown', 'up', 3)
  assert.equal(sent.at(-1)?.aim, undefined)
  assert.ok(sent.at(-1)?.left && sent.at(-1)?.up)
  touch('pointercancel', 'left')
  assert.ok(!sent.at(-1)?.left && sent.at(-1)?.up)
  touch('pointerup', 'up', 3)
  assert.equal(sent.at(-1)?.up, false)
  pointer('pointerdown', 1)
  assert.ok(sent.at(-1)?.aim)
})

test('mouse aim starts immediately and queued motion cannot delay a button or outlive blur', async (t) => {
  const { sent, pointer } = pointerSetup(t)
  pointer('pointermove', 0)
  assert.ok(sent[0].aim)
  pointer('pointermove', 0)
  pointer('pointerdown', 1)
  assert.equal(sent.at(-1)?.fire, true)
  pointer('pointermove', 1)
  window.dispatchEvent(new Event('blur'))
  const count = sent.length
  await new Promise((resolve) => setTimeout(resolve, 45))
  assert.equal(sent.length, count)
  assert.equal(sent.at(-1)?.aim, undefined)
  assert.equal(sent.at(-1)?.fire, false)
})
