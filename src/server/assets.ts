import { readdirSync } from 'node:fs'
import express from 'express'
import Negotiator from 'negotiator'

// The published types omit the preference argument supported by negotiator 1.x.
interface EncodingNegotiator {
  encoding(available: string[], options: { preferred: string[] }): string | undefined
}
const encodings = ['br', 'gzip', 'identity']

export function productionAssets(root: string) {
  const files = new Set(
    readdirSync(root, { recursive: true, encoding: 'utf8' }).map((file) => '/' + file.replaceAll('\\', '/')),
  )
  const router = express.Router()
  router.use((req, res, next) => {
    const path = req.path === '/' ? '/index.html' : req.path
    if (files.has(path + '.webp')) {
      res.vary('Accept')
      if (req.accepts(['png', 'webp']) === 'webp') req.url = path + '.webp'
    } else if (files.has(path + '.br')) {
      res.vary('Accept-Encoding')
      const client: EncodingNegotiator = new Negotiator(req)
      const encoding = client.encoding(encodings, { preferred: encodings })
      if (!encoding) {
        res.status(406).end()
        return
      }
      if (encoding === 'br' || encoding === 'gzip') {
        req.url = path + (encoding === 'br' ? '.br' : '.gz')
        res.type(path.slice(path.lastIndexOf('.') + 1)).set('Content-Encoding', encoding)
      }
    }
    // Only Vite's hashed files can be cached across releases without revalidation.
    if (path.startsWith('/assets/') && files.has(path))
      res.set('Cache-Control', 'public, max-age=31536000, immutable')
    next()
  })
  router.use(express.static(root))
  return router
}
