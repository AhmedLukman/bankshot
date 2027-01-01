import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import express from 'express'
import { Server } from 'socket.io'
import type { ToClient, ToServer } from '../shared/protocol.js'
import { serverParser } from '../shared/wire.js'
import { productionAssets } from './assets.js'
import { canDiscoverLan, serverAddress } from './address.js'
import { attachRooms } from './rooms.js'

const dev = process.argv.includes('--dev')
const { host, port, origin, wildcard } = serverAddress()
const app = express()
app.disable('x-powered-by')
const http = createServer(app)
const io = new Server<ToServer, ToClient>(http, {
  serveClient: false,
  parser: serverParser,
  maxHttpBufferSize: 8192,
  pingInterval: 6000,
  pingTimeout: 6000,
})
const cleanup = attachRooms(io)

function lanAddresses() {
  return Object.entries(networkInterfaces())
    .sort(
      ([a], [b]) =>
        Number(/^(wi-fi|ethernet|en\d|eth|wlan)/i.test(b)) - Number(/^(wi-fi|ethernet|en\d|eth|wlan)/i.test(a)),
    )
    .flatMap(([, data]) => data || [])
    .filter(
      ({ family, internal, address }) =>
        family === 'IPv4' && !internal && /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address),
    )
    .map(({ address }) => address)
}

app.get('/api/local-address', (req, res) => {
  res.set('Cache-Control', 'no-store').json({
    game: 'bankshot',
    address: canDiscoverLan(wildcard, req.socket.remoteAddress, req.hostname) ? lanAddresses()[0] : undefined,
  })
})

if (dev) {
  const { createServer: createVite } = await import('vite')
  const vite = await createVite({ server: { middlewareMode: true, hmr: { server: http } }, appType: 'spa' })
  app.use(vite.middlewares)
} else {
  app.use(productionAssets('dist'))
}
http.listen(port, host, () => {
  console.log('Bankshot  •  ' + origin)
  if (wildcard) for (const ip of lanAddresses()) console.log('Network   •  http://' + ip + ':' + port)
})

function shutdown() {
  cleanup()
  void io.close(() => process.exit(0))
}
process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
