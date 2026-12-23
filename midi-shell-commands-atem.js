#!/usr/bin/env node
import { ATEM_ACTIONS, describeAtem, isInputNumber } from './lib/atem/actions.js';
import { readAtem, runAtemAction } from './lib/atem/client.js';

const USAGE = `Usage: midi-shell-commands-atem <address> program <input>
       midi-shell-commands-atem <address> preview <input>
       midi-shell-commands-atem <address> cut
       midi-shell-commands-atem <address> auto
       midi-shell-commands-atem <address> info

Controls M/E 1 of a Blackmagic ATEM switcher. "info" only looks: it lists the
inputs and what is on program and preview.`;

const [address, action, input = ''] = process.argv.slice(2);

if (!address || address.startsWith('-') || !(action === 'info' || Object.hasOwn(ATEM_ACTIONS, action ?? ''))) {
  console.error(USAGE);
  process.exit(1);
}

try {
  if (action === 'info') {
    const atem = await readAtem(address);
    const label = id => `${id} ${atem.inputs.find(i => i.id === id)?.name ?? ''}`.trim();
    console.log(`${atem.name}\nProgram: ${label(atem.program)}\nPreview: ${label(atem.preview)}\nInputs:`);
    for (const { id } of atem.inputs.filter(i => i.onMe1)) {
      console.log(`  ${label(id)}`);
    }
  }
  else {
    if (ATEM_ACTIONS[action].takesInput && !isInputNumber(input)) {
      throw new Error(input
        ? `"${input}" isn't an input number.`
        : 'No input number. It comes from the note\'s velocity, so this command needs a MIDI note to run it.');
    }
    const { atem, source } = await runAtemAction(address, { action, input });
    console.log(`${describeAtem({ action, input })}${source?.name ? ` (${source.name})` : ''} on ${atem}`);
  }
}
catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
