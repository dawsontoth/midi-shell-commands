import fs from 'node:fs';
import path from 'node:path';
import { readScriptInfo } from './script-metadata.js';
import { state } from './state.js';
import { baseNameOf } from './triggers.js';

export function refreshScripts() {
  try {
    state.scripts = fs.readdirSync(state.watchDir).filter(f => f[0] !== '.');
    state.scriptsWithoutExtension = state.scripts.map(baseNameOf);
    state.scriptInfo = state.scripts.map(script => readScriptInfo(path.join(state.watchDir, script)));
  }
  catch (e) {
    console.error('Failed to read scripts directory:', state.watchDir);
    console.error(e);
  }
}
