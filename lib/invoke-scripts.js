import childProcess from 'node:child_process';
import { isIgnoredRelease } from './is-ignored-release.js';
import { recentlyInvoked } from './recently-invoked.js';
import { log } from './log.js';
import { mapMessageToFileNames } from './map-message-to-file-names.js';
import { reportErrors } from './report-errors.js';
import { scriptEnv } from './script-env.js';
import { state } from './state.js';

// ATEM commands run one after another, so "set preview" then "cut" sent together happen in that order.
let atemQueue = Promise.resolve();

export function invokeScripts(msg) {
  const possibleFileNames = mapMessageToFileNames(msg);
  log(possibleFileNames[0]);
  for (const possibleFileName of possibleFileNames) {
    for (let i = 0; i < state.scriptsWithoutExtension.length; i++) {
      if (state.scriptsWithoutExtension[i] === possibleFileName) {
        const script = state.scripts[i];
        const info = state.scriptInfo[i];
        if (isIgnoredRelease(msg, info, possibleFileName === possibleFileNames[0])) {
          log('Skipping ' + script + ' because velocity 0 means the key was released');
        } else if (recentlyInvoked(script, Date.now(), info.usesVelocity ? msg.velocity : undefined)) {
          log('Skipping ' + script + ' because it was invoked recently');
        } else if (info.kind === 'atem') {
          atemQueue = atemQueue.then(() => execute(script, info, msg));
        } else {
          execute(script, info, msg);
        }
      }
    }
  }
}

function execute(script, { name }, msg) {
  log('Executing ' + script + (name ? ` (${name})` : ''));
  return new Promise(resolve => {
    childProcess.exec(`./${script}`, { cwd: state.watchDir, env: scriptEnv(msg) }, err => {
      reportErrors(err);
      resolve();
    });
  });
}
