import { readFile, writeFile, readdir } from 'node:fs/promises'
import { brotliCompressSync, gzipSync, constants } from 'node:zlib'
import sharp from 'sharp'

// Precompute representations once per build. The game loop never does compression.
for (const name of await readdir('dist', { recursive: true })) {
  const path = 'dist/' + name
  if (/\.(js|css|svg|html)$/.test(name)) {
    const source = await readFile(path)
    const br = brotliCompressSync(source, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } })
    const gz = gzipSync(source, { level: 9 })
    await writeFile(path + '.br', br)
    await writeFile(path + '.gz', gz)
  } else if (/\.png$/.test(name)) {
    const encoded = await sharp(path).webp({ lossless: true, effort: 6 }).toBuffer()
    const original = await sharp(path).ensureAlpha().raw().toBuffer()
    const decoded = await sharp(encoded).ensureAlpha().raw().toBuffer()
    if (!original.equals(decoded)) throw new Error('Lossless conversion failed for ' + name)
    await writeFile(path + '.webp', encoded)
  }
}
