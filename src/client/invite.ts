import { localOnly } from '../shared/hosts.js'

export function inviteOrigin(origin: string, lanAddress?: string): string | undefined {
  const url = new URL(origin)
  if (!localOnly(url.hostname)) return url.origin
  if (!lanAddress) return undefined
  url.hostname = lanAddress
  return localOnly(url.hostname) ? undefined : url.origin
}

// A laptop may join or switch Wi-Fi while the room stays open. Resolve on
// each copy and never reuse the previous network's address after a failure.
export async function resolveInviteOrigin(origin: string, request = fetch) {
  const direct = inviteOrigin(origin)
  if (direct) return direct
  try {
    const response = await request('/api/local-address', {
      cache: 'no-store',
      signal: AbortSignal.timeout(3500),
    })
    if (!response.ok) return undefined
    const { game, address } = await response.json()
    if (game === 'bankshot' && typeof address === 'string') return inviteOrigin(origin, address)
  } catch {
    // The lobby explains the missing network address and lets the host retry.
  }
  return undefined
}
