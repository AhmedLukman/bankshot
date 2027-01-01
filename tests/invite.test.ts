import assert from 'node:assert/strict'
import test from 'node:test'
import { inviteOrigin, resolveInviteOrigin } from '../src/client/invite.js'
import { canDiscoverLan } from '../src/server/address.js'

test('no local invite can be copied before a reachable LAN address is found', () => {
  for (const host of [
    'localhost',
    'localhost.',
    '127.0.0.1',
    '127.0.0.2',
    '[::1]',
    '[::ffff:127.0.0.1]',
    '0.0.0.0',
    '[::]',
  ]) {
    const origin = 'http://' + host + ':4250'
    assert.equal(inviteOrigin(origin), undefined)
    assert.equal(inviteOrigin(origin, '127.0.0.1'), undefined)
    assert.equal(inviteOrigin(origin, '192.168.8.40'), 'http://192.168.8.40:4250')
  }
})

test('invites preserve the current network or hosted game address', () => {
  for (const origin of [
    'https://bankshot.example.com',
    'http://192.168.1.2:3920',
    'https://[2001:db8::1]:4000',
  ]) {
    assert.equal(inviteOrigin(origin), origin)
    assert.equal(inviteOrigin(origin, '10.0.0.1'), origin)
  }
})

test('each local invite retries discovery and follows network changes without caching stale IPs', async () => {
  const origin = 'http://localhost:3920'
  let requests = 0
  const request: typeof fetch = async (url, options) => {
    assert.equal(url, '/api/local-address')
    assert.equal(options?.cache, 'no-store')
    requests++
    if (requests === 1) throw Error('Network unavailable')
    const address = [undefined, undefined, '192.168.8.40', '10.0.0.23', undefined][requests - 1]
    return Response.json({ game: 'bankshot', address })
  }
  assert.equal(await resolveInviteOrigin(origin, request), undefined)
  assert.equal(await resolveInviteOrigin(origin, request), undefined)
  assert.equal(await resolveInviteOrigin(origin, request), 'http://192.168.8.40:3920')
  assert.equal(await resolveInviteOrigin(origin, request), 'http://10.0.0.23:3920')
  assert.equal(await resolveInviteOrigin(origin, request), undefined)
  const publicOrigin = 'https://bankshot.example.com'
  assert.equal(await resolveInviteOrigin(publicOrigin, request), publicOrigin)
  assert.equal(requests, 5)
})

test('LAN discovery accepts local aliases only over loopback on a network listener', () => {
  for (const host of [
    'localhost',
    'localhost.',
    '127.0.0.1',
    '127.0.0.2',
    '[::1]',
    '[::ffff:7f00:1]',
    '0.0.0.0',
    '[::]',
  ]) {
    assert.equal(inviteOrigin('http://' + host + ':3920'), undefined)
    for (const remote of ['127.0.0.1', '127.0.0.2', '::1', '::ffff:127.0.0.1']) {
      assert.equal(canDiscoverLan(true, remote, host), true)
      assert.equal(canDiscoverLan(false, remote, host), false)
    }
    assert.equal(canDiscoverLan(true, '192.168.1.4', host), false)
    assert.equal(canDiscoverLan(true, '::ffff:10.0.0.1', host), false)
    assert.equal(canDiscoverLan(true, undefined, host), false)
  }
  assert.equal(canDiscoverLan(true, '127.0.0.1', 'bankshot.example.com'), false)
})
