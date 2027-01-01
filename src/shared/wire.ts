import { Decoder, Encoder, PacketType, type Packet } from 'socket.io-parser'
import { SnapshotDecoder, STREAM } from './snapshots.js'
import type { Input } from './protocol.js'

// Socket.IO normally wraps binary events in a second, textual placeholder packet.
// Use one WebSocket message for each direction's only binary event. All other events,
// acknowledgments, heartbeats and handshakes keep the standard Socket.IO protocol.
function bytes(data: ArrayBuffer | Uint8Array): Uint8Array {
  return data instanceof Uint8Array ? data : new Uint8Array(data)
}

class ServerEncoder extends Encoder {
  override encode(packet: Packet) {
    if (packet.type === PacketType.EVENT && packet.data[0] === 'snapshot') return [packet.data[1]]
    return super.encode(packet)
  }
}

class ClientDecoder extends Decoder {
  private snapshots = new SnapshotDecoder()
  override add(data: string | ArrayBuffer | Uint8Array) {
    if (typeof data === 'string') return super.add(data)
    const frame = this.snapshots.decode(bytes(data))
    this.emitReserved('decoded', { type: PacketType.EVENT, nsp: '/', data: ['frame', frame] })
  }
}

class ClientEncoder extends Encoder {
  override encode(packet: Packet) {
    if (packet.type !== PacketType.EVENT || packet.data[0] !== 'input') return super.encode(packet)
    const { up, down, left, right, fire, aim }: Input = packet.data[1]
    const flags = (up ? 1 : 0) | (down ? 2 : 0) | (left ? 4 : 0) | (right ? 8 : 0) | (fire ? 16 : 0)
    if (!aim) return [Uint8Array.of(flags)]
    const view = new DataView(new ArrayBuffer(17))
    view.setUint8(0, flags)
    view.setFloat64(1, aim.x, true)
    view.setFloat64(9, aim.y, true)
    return [new Uint8Array(view.buffer)]
  }
}

class ServerDecoder extends Decoder {
  override add(data: string | ArrayBuffer | Uint8Array) {
    if (typeof data === 'string') return super.add(data)
    const raw = bytes(data)
    if ((raw.length !== 1 && raw.length !== 17) || raw[0] > 31) throw Error('Invalid control packet')
    const bits = raw[0]
    const input: Input = {
      up: !!(bits & 1),
      down: !!(bits & 2),
      left: !!(bits & 4),
      right: !!(bits & 8),
      fire: !!(bits & 16),
    }
    if (raw.length === 17) {
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
      input.aim = { x: view.getFloat64(1, true), y: view.getFloat64(9, true) }
    }
    this.emitReserved('decoded', { type: PacketType.EVENT, nsp: '/', data: ['input', input] })
  }
}

export const serverParser = { Encoder: ServerEncoder, Decoder: ServerDecoder }
export const streamOptions = {
  auth: { stream: STREAM },
  parser: { Encoder: ClientEncoder, Decoder: ClientDecoder },
}

// Only clients that send a receipt after saving the session should opt in.
export const clientOptions = { ...streamOptions, auth: { ...streamOptions.auth, confirmSeat: true } }
