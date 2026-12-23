import dgram from 'node:dgram';

/**
 * A stand-in ATEM on a free loopback port. It speaks the same packets as the real one (checked against a
 * 2 M/E Constellation HD, protocol 2.32) and records the commands it's sent, e.g. "CPgI 00000003".
 */
export async function startFakeAtem({ full = false, silent = false, ignoreFirst = 0, inputs = DEFAULT_INPUTS } = {}) {
  const socket = dgram.createSocket('udp4');
  const commands = [];
  const seen = new Set();
  let sessions = 0;
  let disconnects = 0;

  socket.on('message', (packet, from) => {
    if (silent) {
      return;
    }
    const flags = packet[0] >> 3;
    const session = packet.readUInt16BE(2);
    const reply = (replyFlags, options) => socket.send(buildPacket(replyFlags, options), from.port, from.address);
    if (flags & 0x02) {
      if (packet[12] === 0x04) {
        disconnects++;
        return;
      }
      reply(0x02, { session, payload: Buffer.from([full ? 0x03 : 0x02, 0, 0, 1, 0, 0, 0, 0]) });
      return;
    }
    if (flags & 0x10 && packet.readUInt16BE(4) === 0) {
      // The hello was acknowledged: send the state, in two packets like the real one's many.
      const next = 0x8000 + ++sessions;
      reply(0x01, { session: next, id: 1, payload: Buffer.concat([block('_pin', text('Fake ATEM', 44)), ...inputs.map(inputBlock)]) });
      reply(0x01, {
        session: next,
        id: 2,
        payload: Buffer.concat([block('PrgI', [0, 0, 0, 1]), block('PrvI', [0, 0, 0, 2, 0, 0, 0, 0]), block('PrgI', [1, 0, 0, 9]), block('InCm', [1, 0, 0, 0])]),
      });
      return;
    }
    if (flags & 0x01) {
      if (ignoreFirst-- > 0) {
        return;
      }
      const id = packet.readUInt16BE(10);
      if (!seen.has(`${session}.${id}`)) {
        seen.add(`${session}.${id}`);
        commands.push(`${packet.toString('latin1', 16, 20)} ${packet.toString('hex', 20)}`);
      }
      reply(0x10, { session, ack: id });
    }
  });
  await new Promise(resolve => socket.bind(0, '127.0.0.1', resolve));
  return {
    address: `127.0.0.1:${socket.address().port}`,
    commands,
    disconnects: () => disconnects,
    close: () => new Promise(resolve => socket.close(resolve)),
  };
}

const DEFAULT_INPUTS = [
  { id: 0, name: 'Black' },
  { id: 1, name: 'Primary' },
  { id: 2, name: 'Wide' },
  { id: 3, name: 'Secondary' },
  { id: 10010, name: 'LIVE', onMe1: false },
];

function inputBlock({ id, name, onMe1 = true }) {
  const data = Buffer.alloc(36);
  data.writeUInt16BE(id, 0);
  data.write(name, 2);
  data[35] = onMe1 ? 0x03 : 0x00;
  return block('InPr', data);
}

function block(name, data) {
  const buffer = Buffer.alloc(8 + data.length);
  buffer.writeUInt16BE(buffer.length, 0);
  buffer.write(name, 4, 'latin1');
  Buffer.from(data).copy(buffer, 8);
  return buffer;
}

function text(value, length) {
  const buffer = Buffer.alloc(length);
  buffer.write(value);
  return buffer;
}

function buildPacket(flags, { session, ack = 0, id = 0, payload = Buffer.alloc(0) }) {
  const packet = Buffer.alloc(12 + payload.length);
  packet.writeUInt16BE((flags << 11) | packet.length, 0);
  packet.writeUInt16BE(session, 2);
  packet.writeUInt16BE(ack, 4);
  packet.writeUInt16BE(id, 10);
  payload.copy(packet, 12);
  return packet;
}
