// Socket addresses can be IPv4, IPv6 or IPv4 mapped into an IPv6 socket.
export function isLoopbackIP(address: string) {
  return (
    address === '::1' || /^(?:::ffff:)?127(?:\.\d{1,3}){3}$|^::ffff:7f[\da-f]{2}:[\da-f]{1,4}$/i.test(address)
  )
}

// Browser URL hostnames and Express hostnames enclose IPv6 literals in brackets.
export function localOnly(host: string) {
  const address = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  return (
    isLoopbackIP(address) || /^(?:.*\.)?localhost\.?$/i.test(host) || address === '0.0.0.0' || address === '::'
  )
}
