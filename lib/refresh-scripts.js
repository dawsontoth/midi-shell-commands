import fs from 'node:fs';
import path from 'node:path';
import { readScriptName } from './script-metadata.js';
import { state } from './state.js';
import { baseNameOf } from './triggers.js';

export function refreshScripts() {
  try {
    state.scripts = fs.readdirSync(state.watchDir).filter(f => f[0] !== '.');
    state.scriptsWithoutExtension = state.scripts.map(baseNameOf);
    state.scriptNames = state.scripts.map(script => readScriptName(path.join(state.watchDir, script)));
  }
  catch (e) {
    console.error('Failed to read scripts directory:', state.watchDir);
    console.error(e);
  }
}
