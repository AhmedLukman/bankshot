import { isLoopbackIP, localOnly } from '../shared/hosts.js'

// The launcher opens the server directly in a browser. A standalone server
// behind a reverse proxy can still bind its own internal port.
// https://fetch.spec.whatwg.org/#port-blocking
const blockedPorts = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109,
  110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530,
  531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045,
  4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
])

export function launcherOrigin(host?: string, port?: number) {
  const address = serverAddress(host, port)
  if (blockedPorts.has(address.port)) {
    throw new RangeError('Browsers block port ' + address.port + '. Choose another PORT, such as 3920.')
  }
  return address.origin
}

export function canDiscoverLan(wildcard: boolean, remoteAddress: string | undefined, hostname: string) {
  return wildcard && !!remoteAddress && isLoopbackIP(remoteAddress) && !!hostname && localOnly(hostname)
}

// The launcher and the server must agree on a reachable URL, including IPv6.
export function serverAddress(host = process.env.HOST || '0.0.0.0', port = Number(process.env.PORT || 3920)) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new RangeError('PORT must be an integer from 1 to 65535.')
  }
  const wildcard = host === '0.0.0.0' || host === '::'
  const target = host === '0.0.0.0' ? 'localhost' : host === '::' ? '::1' : host
  const name = target.includes(':') ? '[' + target + ']' : target
  return { host, port, wildcard, origin: 'http://' + name + ':' + port }
}
