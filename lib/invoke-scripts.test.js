import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFakeAtem } from '../tests/fake-atem.js';
import { createScriptsStore } from './gui/scripts-store.js';
import { invokeScripts } from './invoke-scripts.js';
import { refreshScripts } from './refresh-scripts.js';
import { state } from './state.js';

// The real thing end to end: a MIDI message runs a script the GUI wrote, which talks to a (fake) ATEM.
let dir;
let fake;
let store;
let channel = 0;

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msc-invoke-'));
  store = createScriptsStore(dir);
  fake = await startFakeAtem();
  store.saveSettings({ atemAddress: fake.address });
  state.watchDir = dir;
  channel++; // The "ran recently" memory outlives a test, so don't share file names.
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fake.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const add = (note, fields) => store.save({ trigger: { type: 'noteon', note, channel, velocity: null }, ...fields });
const press = (note, velocity) => invokeScripts({ _type: 'noteon', note, channel, velocity });

describe('invokeScripts', () => {
  it('uses the velocity as the ATEM input, even in quick succession', async () => {
    add(10, { kind: 'atem', atem: { action: 'program' } });
    refreshScripts();
    press(10, 1);
    press(10, 1); // A repeat, like the same note from two MIDI inputs.
    press(10, 0); // Key released.
    press(10, 3);
    press(10, 1);
    await expect.poll(() => fake.commands, { timeout: 8000 }).toEqual(['CPgI 00000001', 'CPgI 00000003', 'CPgI 00000001']);
  }, 10000);

  it('runs ATEM commands in the order they arrive', async () => {
    add(10, { kind: 'atem', atem: { action: 'preview' } });
    add(11, { kind: 'atem', atem: { action: 'cut' } });
    add(12, { kind: 'atem', atem: { action: 'preview', input: '1' } });
    add(13, { kind: 'atem', atem: { action: 'auto' } });
    refreshScripts();
    press(10, 3);
    press(11, 127);
    press(12, 127);
    press(13, 127);
    await expect.poll(() => fake.commands, { timeout: 8000 })
      .toEqual(['CPvI 00000003', 'DCut 00000000', 'CPvI 00000001', 'DAut 00000000']);
  }, 10000);

  it('gives every script the note that ran it', async () => {
    add(20, { body: 'echo "$MIDI_EVENT $MIDI_NOTE $MIDI_CHANNEL $MIDI_VELOCITY" > out.txt' });
    refreshScripts();
    press(20, 64);
    const out = path.join(dir, 'out.txt');
    await expect.poll(() => fs.existsSync(out) && fs.readFileSync(out, 'utf8'), { timeout: 5000 }).toBe(`noteon 20 ${channel} 64\n`);
  });
});
