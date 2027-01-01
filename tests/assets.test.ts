import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import express from 'express'
import { productionAssets } from '../src/server/assets.js'

test('asset responses prefer Brotli on ties and honor client quality and exclusions', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bankshot-assets-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const content = Buffer.from('console.log("test")')
  const path = join(root, 'game.js')
  writeFileSync(path, content)
  writeFileSync(path + '.br', brotliCompressSync(content))
  writeFileSync(path + '.gz', gzipSync(content))
  const server = createServer(express().use(productionAssets(root)))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  for (const [accept, encoding] of [
    ['gzip, deflate, br, zstd', 'br'],
    ['br, gzip', 'br'],
    ['gzip;q=0.6, br;q=0.6', 'br'],
    ['br;q=0.3, gzip', 'gzip'],
    ['br;q=0, gzip', 'gzip'],
    ['identity;q=1, gzip;q=0.5, br;q=0.8', null],
    ['identity', null],
    ['identity;q=0, br;q=0, gzip;q=0', 'unacceptable'],
  ] as const) {
    const res: Response = await fetch('http://127.0.0.1:' + address.port + '/game.js', {
      headers: { 'Accept-Encoding': accept },
    })
    if (encoding === 'unacceptable') {
      assert.equal(res.status, 406)
      continue
    }
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-encoding'), encoding, accept)
    assert.match(res.headers.get('vary') || '', /Accept-Encoding/i)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), content)
  }
})
