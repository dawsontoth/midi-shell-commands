import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SERVICE_LABEL = 'com.midi-shell-commands';

export function plistPath() {
  return path.join(os.homedir(), 'Library', 'LaunchAgents', `${SERVICE_LABEL}.plist`);
}

/**
 * Reads the LaunchAgent that post-install.js sets up: which folder it watches and its PATH.
 * Returns null when there is no LaunchAgent (or we are not on macOS).
 */
export function readServiceConfig() {
  if (process.platform !== 'darwin' || !fs.existsSync(plistPath())) {
    return null;
  }
  try {
    const json = childProcess.execFileSync('plutil', ['-convert', 'json', '-o', '-', plistPath()], { encoding: 'utf8', timeout: 5000 });
    const plist = JSON.parse(json);
    const args = plist.ProgramArguments || [];
    return {
      watchDir: args.length > 1 ? args[args.length - 1] : undefined,
      path: plist.EnvironmentVariables?.PATH,
    };
  }
  catch {
    return null;
  }
}

/**
 * Whether the background LaunchAgent is installed and running, with a hint when it is not.
 */
export async function getServiceStatus() {
  if (process.platform !== 'darwin') {
    return { supported: false };
  }
  const config = readServiceConfig();
  if (!config) {
    return {
      supported: true,
      installed: false,
      hint: 'No background service is installed. Run "npm install -g midi-shell-commands" to set it up.',
    };
  }

  const output = await new Promise(resolve => {
    childProcess.execFile('launchctl', ['list', SERVICE_LABEL], { encoding: 'utf8', timeout: 5000 }, (err, stdout) => {
      resolve(err ? null : stdout);
    });
  });
  if (output === null) {
    return {
      supported: true,
      installed: true,
      running: false,
      watchDir: config.watchDir,
      hint: `The background service is installed but not loaded. Load it with: launchctl load -w ${plistPath()}`,
    };
  }

  const pid = numberField(output, 'PID');
  const lastExitStatus = numberField(output, 'LastExitStatus');
  const status = {
    supported: true,
    installed: true,
    running: pid !== null,
    pid,
    watchDir: config.watchDir,
  };
  if (!status.running) {
    status.hint = lastExitStatus === 127 << 8
      ? 'The background service can\'t find node. Reinstall with "npm install -g midi-shell-commands" to fix its PATH.'
      : `The background service is not running (last exit status ${lastExitStatus ?? 'unknown'}). Check ~/Library/Logs/midi-shell-commands.stderr.log`;
  }
  return status;
}

function numberField(output, key) {
  const match = new RegExp(`"${key}"\\s*=\\s*(-?\\d+);`).exec(output);
  return match ? Number(match[1]) : null;
}
