import assert from 'node:assert/strict'
import test from 'node:test'
import { FrameRate } from '../src/client/frameRate.js'

test('FPS counts real draw intervals and updates only after a full sampling window', () => {
  const rate = new FrameRate()
  assert.equal(rate.sample(0), undefined)
  for (let i = 1; i < 144; i++) assert.equal(rate.sample((i * 1000) / 144), undefined)
  assert.equal(rate.sample(1000), 144)
  for (let i = 1; i < 30; i++) rate.sample(1000 + i * 33)
  // Include a late frame and use the actual elapsed time.
  assert.equal(rate.sample(2100), 27)
})

test('returning to a tab starts a fresh FPS sample', () => {
  const rate = new FrameRate()
  rate.sample(0)
  rate.sample(16)
  rate.reset()
  assert.equal(rate.sample(60000), undefined)
  for (let i = 1; i < 60; i++) rate.sample(60000 + i * (1000 / 60))
  assert.equal(rate.sample(61000), 60)
})
