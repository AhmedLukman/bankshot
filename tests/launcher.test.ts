import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { launcherOrigin, serverAddress } from '../src/server/address.js'

test('launcher probes a reachable address for each server binding', () => {
  for (const [host, target, wildcard] of [
    ['0.0.0.0', 'localhost', true],
    ['::', '[::1]', true],
    ['192.168.1.20', '192.168.1.20', false],
    ['::1', '[::1]', false],
    ['localhost', 'localhost', false],
  ] as const) {
    assert.deepEqual(serverAddress(host, 4200), {
      host,
      port: 4200,
      wildcard,
      origin: 'http://' + target + ':4200',
    })
  }
})

test('launcher rejects browser-blocked ports before starting a server', () => {
  for (const port of [1, 21, 6000, 6667, 10080]) {
    assert.throws(() => launcherOrigin('localhost', port), /Browsers block port .*3920/)
  }
  assert.equal(launcherOrigin('0.0.0.0', 3920), 'http://localhost:3920')
  assert.equal(launcherOrigin('::1', 6001), 'http://[::1]:6001')
  assert.equal(serverAddress('127.0.0.1', 6000).port, 6000)
})

test('launcher and server reject port zero and invalid port numbers', () => {
  for (const port of [0, -1, 65536, 4.5, NaN, Infinity]) {
    assert.throws(() => serverAddress('localhost', port), /PORT must be an integer from 1 to 65535/)
  }
  for (const port of [1, 65535]) assert.equal(serverAddress('localhost', port).port, port)
})

test('launcher reinstalls on lock changes and missing dependencies, even with Express present', async (t) => {
  const { dependenciesCurrent, recordInstall } = await import(
    new URL('../scripts/build-state.mjs', import.meta.url).href
  )
  const root = mkdtempSync(join(tmpdir(), 'bankshot-install-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ dependencies: { express: '5' }, devDependencies: { sharp: '0.35' } }),
  )
  writeFileSync(join(root, 'package-lock.json'), 'lock one')
  for (const name of ['express', 'sharp']) {
    mkdirSync(join(root, 'node_modules', name), { recursive: true })
    writeFileSync(join(root, 'node_modules', name, 'package.json'), '{}')
  }
  assert.equal(dependenciesCurrent(root), false)
  recordInstall(root)
  assert.equal(dependenciesCurrent(root), true)
  writeFileSync(join(root, 'package-lock.json'), 'lock two')
  assert.equal(dependenciesCurrent(root), false)
  recordInstall(root)
  assert.equal(dependenciesCurrent(root), true)
  rmSync(join(root, 'node_modules/sharp/package.json'))
  assert.equal(dependenciesCurrent(root), false)
})

test('launcher refreshes changed sources and missing build outputs', async (t) => {
  const { beginBuild, buildCurrent, recordBuild } = await import(
    new URL('../scripts/build-state.mjs', import.meta.url).href
  )
  const root = mkdtempSync(join(tmpdir(), 'bankshot-build-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const dir of ['scripts', 'src/server', 'public', 'dist/assets', 'build/server']) {
    mkdirSync(join(root, dir), { recursive: true })
  }
  for (const file of [
    'index.html',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'tsconfig.server.json',
    'vite.config.ts',
    'src/server/main.ts',
    'public/logo.svg',
    'scripts/pack.mjs',
    'dist/index.html',
    'dist/assets/index.js',
    'build/server/main.js',
    'build/server/address.js',
  ]) {
    writeFileSync(join(root, file), 'original')
  }
  assert.equal(buildCurrent(root), false)
  recordBuild(beginBuild(root), root)
  assert.equal(buildCurrent(root), true)
  for (const file of ['src/server/main.ts', 'public/logo.svg', 'scripts/pack.mjs', 'package-lock.json']) {
    const inProgress = beginBuild(root)
    assert.equal(buildCurrent(root), false)
    writeFileSync(join(root, file), 'modified')
    assert.throws(() => recordBuild(inProgress, root), /changed during the build/)
    assert.equal(buildCurrent(root), false)
    recordBuild(beginBuild(root), root)
    assert.equal(buildCurrent(root), true)
  }
  rmSync(join(root, 'public/logo.svg'))
  assert.equal(buildCurrent(root), false)
  recordBuild(beginBuild(root), root)
  assert.equal(buildCurrent(root), true)
  rmSync(join(root, 'dist/assets/index.js'))
  assert.equal(buildCurrent(root), false)
})
