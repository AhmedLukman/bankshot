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

const SEQUENCE = 32

class ClientEncoder extends Encoder {
  override encode(packet: Packet) {
    if (packet.type !== PacketType.EVENT || packet.data[0] !== 'input') return super.encode(packet)
    const { up, down, left, right, fire, aim, seq }: Input = packet.data[1]
    const flags = (up ? 1 : 0) | (down ? 2 : 0) | (left ? 4 : 0) | (right ? 8 : 0) | (fire ? 16 : 0)
    const size = aim ? 17 : 1
    const raw = new Uint8Array(size + (seq === undefined ? 0 : 2))
    raw[0] = flags
    if (aim) {
      const view = new DataView(raw.buffer)
      view.setFloat64(1, aim.x, true)
      view.setFloat64(9, aim.y, true)
    }
    if (seq !== undefined) {
      raw[0] |= SEQUENCE
      raw[size] = seq
      raw[size + 1] = seq >>> 8
    }
    return [raw]
  }
}

class ServerDecoder extends Decoder {
  override add(data: string | ArrayBuffer | Uint8Array) {
    if (typeof data === 'string') return super.add(data)
    const raw = bytes(data)
    const bits = raw[0]
    const size = raw.length - (bits & SEQUENCE ? 2 : 0)
    if ((size !== 1 && size !== 17) || bits > 63) throw Error('Invalid control packet')
    const input: Input = {
      up: !!(bits & 1),
      down: !!(bits & 2),
      left: !!(bits & 4),
      right: !!(bits & 8),
      fire: !!(bits & 16),
    }
    if (size === 17) {
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
      input.aim = { x: view.getFloat64(1, true), y: view.getFloat64(9, true) }
    }
    if (bits & SEQUENCE) input.seq = raw[size] | (raw[size + 1] << 8)
    this.emitReserved('decoded', { type: PacketType.EVENT, nsp: '/', data: ['input', input] })
  }
}

export const serverParser = { Encoder: ServerEncoder, Decoder: ServerDecoder }
export const streamOptions = {
  auth: { stream: STREAM, adjacent: true },
  parser: { Encoder: ClientEncoder, Decoder: ClientDecoder },
}

// Only clients that send a receipt after saving the session should opt in.
export const clientOptions = { ...streamOptions, auth: { ...streamOptions.auth, confirmSeat: true } }
