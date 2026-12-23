import dgram from 'node:dgram';
import { ATEM_ACTIONS, isInputNumber } from './actions.js';

/*
 * Just enough of Blackmagic's ATEM protocol (UDP port 9910) to press a few buttons on M/E 1.
 *
 * Every packet has a 12 byte header: flags and length, session, the packet being acknowledged, and its own number.
 * After a hello, the switcher sends its whole state (about 25 ms on a local network) and then takes commands.
 */

const DEFAULT_PORT = 9910;
const HEADER_BYTES = 12;
const FLAG_ACK_REQUEST = 0x01;
const FLAG_HELLO = 0x02;
const FLAG_ACK = 0x10;
const HELLO_SESSION = 0x53ab;
const HELLO_CONNECT = 0x01;
const HELLO_ACCEPTED = 0x02;
const HELLO_DISCONNECT = 0x04;
const MAX_PACKET_ID = 1 << 15;
const HELLO_RETRY_MS = 400;
const COMMAND_RETRY_MS = 60;

const ME1 = 0;
const COMMANDS = { program: 'CPgI', preview: 'CPvI', cut: 'DCut', auto: 'DAut' };

/**
 * Connects, does one thing on M/E 1, and disconnects. Resolves once the switcher has confirmed it.
 */
export async function runAtemAction(address, { action, input }, options) {
  const takesInput = ATEM_ACTIONS[action].takesInput;
  if (takesInput && !isInputNumber(input)) {
    throw new Error(`"${input}" isn't an input number.`);
  }
  const atem = await connectAtem(address, options);
  try {
    let source;
    if (takesInput) {
      // The switcher silently ignores inputs it doesn't have, so say so here.
      source = atem.inputs.find(i => i.id === Number(input) && i.onMe1);
      if (!source) {
        throw new Error(`The ${atem.name} has no input ${input} for M/E 1.`);
      }
    }
    await atem.send(COMMANDS[action], takesInput ? inputPayload(source.id) : Buffer.from([ME1, 0, 0, 0]));
    return { atem: atem.name, source };
  }
  finally {
    await atem.close();
  }
}

/**
 * Reads the switcher's name, inputs and what's on M/E 1, without changing anything.
 */
export async function readAtem(address, options) {
  const atem = await connectAtem(address, options);
  await atem.close();
  return { name: atem.name, inputs: atem.inputs, program: atem.program, preview: atem.preview };
}

async function connectAtem(address, { timeoutMs = 2500 } = {}) {
  const [host, port] = String(address).split(':');
  const socket = dgram.createSocket('udp4');
  const atem = { name: 'ATEM', inputs: [], program: null, preview: null, send, close };
  let session = HELLO_SESSION;
  let accepted = false;
  let lastReceived = 0;
  let lastSent = 0;
  let closed = false;
  // The step being waited for: { resolve, reject, packetId }.
  let waiting = null;

  function transmit(flags, { ack = 0, id = 0, payload = Buffer.alloc(0) } = {}, done) {
    const packet = Buffer.alloc(HEADER_BYTES + payload.length);
    packet.writeUInt16BE((flags << 11) | packet.length, 0);
    packet.writeUInt16BE(session, 2);
    packet.writeUInt16BE(ack, 4);
    packet.writeUInt16BE(id, 10);
    payload.copy(packet, HEADER_BYTES);
    // Failed sends show up as a retry or a timeout.
    socket.send(packet, done ?? (() => {}));
  }

  // Sends a packet, again every retryMs, until something settles `waiting`. UDP loses packets now and then.
  function waitFor(sendPacket, { retryMs, message, packetId }) {
    return new Promise((resolve, reject) => {
      const retry = setInterval(sendPacket, retryMs);
      const timeout = setTimeout(() => waiting.reject(new Error(message)), timeoutMs);
      const settle = callback => value => {
        clearInterval(retry);
        clearTimeout(timeout);
        waiting = null;
        callback(value);
      };
      waiting = { packetId, resolve: settle(resolve), reject: settle(reject) };
      sendPacket();
    });
  }

  function onPacket(packet) {
    if (closed || packet.length < HEADER_BYTES || (packet.readUInt16BE(0) & 0x07ff) !== packet.length) {
      return;
    }
    const flags = packet[0] >> 3;
    if (flags & FLAG_HELLO) {
      if (packet[HEADER_BYTES] !== HELLO_ACCEPTED) {
        waiting?.reject(new Error(`The ATEM at ${address} has no room for another connection. Close a control panel or ATEM Software Control.`));
      }
      else if (!accepted) {
        accepted = true;
        transmit(FLAG_ACK);
      }
      return;
    }
    if (!accepted) {
      return;
    }
    session = packet.readUInt16BE(2);
    if (flags & FLAG_ACK_REQUEST) {
      const isNext = packet.readUInt16BE(10) === (lastReceived + 1) % MAX_PACKET_ID;
      if (isNext) {
        lastReceived = packet.readUInt16BE(10);
      }
      // After a gap this asks again for what's missing; the switcher resends everything not acknowledged.
      transmit(FLAG_ACK, { ack: lastReceived });
      if (isNext) {
        readBlocks(packet);
      }
    }
    if (flags & FLAG_ACK && waiting?.packetId && packet.readUInt16BE(4) >= waiting.packetId) {
      waiting.resolve();
    }
  }

  function readBlocks(packet) {
    for (let at = HEADER_BYTES; at + 8 <= packet.length;) {
      const length = packet.readUInt16BE(at);
      if (length < 8) {
        return;
      }
      onState(packet.toString('latin1', at + 4, at + 8), packet.subarray(at + 8, at + length));
      at += length;
    }
  }

  function onState(name, data) {
    if (name === '_pin') {
      atem.name = readString(data, 0, 40) || atem.name;
    }
    else if (name === 'InPr') {
      atem.inputs.push({
        id: data.readUInt16BE(0),
        name: readString(data, 2, 22),
        onMe1: data.length < 36 || (data[35] & 1) === 1,
      });
    }
    else if (name === 'PrgI' && data[0] === ME1) {
      atem.program = data.readUInt16BE(2);
    }
    else if (name === 'PrvI' && data[0] === ME1) {
      atem.preview = data.readUInt16BE(2);
    }
    else if (name === 'InCm' && !waiting?.packetId) {
      waiting?.resolve();
    }
  }

  function send(name, data) {
    const block = Buffer.alloc(8 + data.length);
    block.writeUInt16BE(block.length, 0);
    block.write(name, 4, 'latin1');
    data.copy(block, 8);
    const id = ++lastSent;
    // A resent packet keeps its number, so the switcher never cuts twice.
    return waitFor(() => transmit(FLAG_ACK_REQUEST, { id, payload: block }), {
      packetId: id,
      retryMs: COMMAND_RETRY_MS,
      message: `The ATEM at ${address} stopped answering before it confirmed the command.`,
    });
  }

  // Says goodbye, so the switcher frees the connection right away (it only has a few).
  function close() {
    closed = true;
    return new Promise(resolve => {
      const finish = () => socket.close(resolve);
      if (accepted) {
        transmit(FLAG_HELLO, { payload: helloPayload(HELLO_DISCONNECT) }, finish);
      }
      else {
        finish();
      }
    });
  }

  const noAnswer = `No answer from an ATEM at ${address}. Check its address, and that it's on and on this network.`;
  try {
    await new Promise((resolve, reject) => {
      socket.once('error', reject);
      socket.connect(Number(port) || DEFAULT_PORT, host, err => (err ? reject(err) : resolve()));
    });
    socket.removeAllListeners('error');
    socket.on('error', () => waiting?.reject(new Error(noAnswer)));
    socket.on('message', onPacket);
    await waitFor(() => !accepted && transmit(FLAG_HELLO, { payload: helloPayload(HELLO_CONNECT) }), {
      retryMs: HELLO_RETRY_MS,
      message: noAnswer,
    });
  }
  catch (e) {
    await close();
    throw e.code ? new Error(noAnswer, { cause: e }) : e;
  }
  return atem;
}

function helloPayload(kind) {
  return Buffer.from([kind, 0, 0, 0, 0, 0, 0, 0]);
}

function inputPayload(source) {
  const data = Buffer.alloc(4);
  data[0] = ME1;
  data.writeUInt16BE(source, 2);
  return data;
}

function readString(data, start, end) {
  const text = data.toString('utf8', start, end);
  const nul = text.indexOf('\0');
  return (nul < 0 ? text : text.slice(0, nul)).trim();
}
