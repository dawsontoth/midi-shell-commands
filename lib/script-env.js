import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ATEM_COMMAND = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'midi-shell-commands-atem.js');

/**
 * The environment a script runs with. It can read the note that ran it from MIDI_EVENT (noteon or noteoff),
 * MIDI_NOTE, MIDI_CHANNEL and MIDI_VELOCITY.
 */
export function scriptEnv(msg, base = process.env) {
  const env = { ...base, MIDI_SHELL_COMMANDS_ATEM: ATEM_COMMAND };
  const values = { MIDI_EVENT: msg._type, MIDI_NOTE: msg.note, MIDI_CHANNEL: msg.channel, MIDI_VELOCITY: msg.velocity };
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || value === null) {
      delete env[key];
    }
    else {
      env[key] = String(value);
    }
  }
  return env;
}
