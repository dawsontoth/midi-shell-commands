#!/usr/bin/env node
import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMidiMonitor } from './lib/gui/midi-monitor.js';
import { createScriptsStore } from './lib/gui/scripts-store.js';
import { createGuiServer, sessionCookieName } from './lib/gui/server.js';
import { getServiceStatus, readServiceConfig } from './lib/gui/service-status.js';
import { loadOrCreateToken } from './lib/gui/token.js';
import { log } from './lib/log.js';

const DEFAULT_PORT = 7313;
const USAGE = `Usage: midi-shell-commands-gui [scripts-directory] [--port <port>] [--no-open] [--no-midi] [--service]

Opens a browser window for managing your MIDI shell command scripts.
The scripts directory defaults to the one the background service watches,
or ~/Documents/MidiShellCommands. If the GUI is already running for that
folder (it runs in the background on macOS), this just opens it.

--service  Run as the always-on GUI: never open a browser, and wait for the
           port if something else is using it.`;

const options = parseArgs(process.argv.slice(2));
const serviceConfig = readServiceConfig();
const dir = path.resolve(options.dir
  || serviceConfig?.watchDir
  || path.join(os.homedir(), 'Documents', 'MidiShellCommands'));
fs.mkdirSync(dir, { recursive: true });

// The same key every time, so a browser that opened the GUI once can bookmark it.
const token = loadOrCreateToken();

if (!options.service && await openRunningGui()) {
  process.exit(0);
}

// Test runs use the background service's PATH, so "works here" means "works when MIDI triggers it".
const store = createScriptsStore(dir, { runPath: serviceConfig?.path });

let server;
let midiMonitor;
if (options.midi) {
  try {
    const easymidi = (await import('easymidi')).default;
    midiMonitor = createMidiMonitor({
      easymidi,
      onMessage: msg => server.broadcast('midi', {
        msg,
        matches: msg._type === 'noteon' || msg._type === 'noteoff' ? store.matchesFor(msg) : [],
        at: Date.now(),
      }),
      onInputsChanged: inputs => server.broadcast('inputs', { inputs }),
    });
  }
  catch (e) {
    log(`MIDI monitoring is unavailable: ${e.message}`);
  }
}

server = createGuiServer({ store, token, getServiceStatus, midiMonitor });
const stopWatching = store.watch(() => server.broadcast('scripts', {}));

server.on('error', err => {
  if (err.code === 'EADDRINUSE' && options.port === DEFAULT_PORT && !options.portExplicit) {
    server.listen(0, '127.0.0.1');
    return;
  }
  // As a service, exit and let launchd try again in a few seconds.
  log(`Could not start the GUI: ${err.message}`);
  process.exit(1);
});

server.on('listening', () => {
  const address = `http://127.0.0.1:${server.address().port}`;
  midiMonitor?.start();
  log(`Managing scripts in ${dir}`);
  if (options.service) {
    // Logs are no place for the key: midi-shell-commands-gui opens the page with it.
    log(`GUI running at ${address} (run midi-shell-commands-gui to open it)`);
    return;
  }
  log(`GUI running at ${address}/?token=${token}`);
  log('Press Ctrl+C to stop.');
  if (options.open) {
    openBrowser(`${address}/?token=${token}`);
  }
});

server.listen(options.port, '127.0.0.1');

function shutdown() {
  stopWatching();
  midiMonitor?.stop();
  server.closeEventStreams();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

/**
 * If a GUI for this folder is already answering on the port (usually the always-on one), opens that instead.
 */
async function openRunningGui() {
  const address = `http://127.0.0.1:${options.port}`;
  let state;
  try {
    const res = await fetch(`${address}/api/state`, {
      headers: { Cookie: `${sessionCookieName(options.port)}=${token}` },
      signal: AbortSignal.timeout(2000),
    });
    state = res.ok ? await res.json() : null;
  }
  catch {
    return false;
  }
  if (!state || path.resolve(state.dir) !== dir) {
    return false;
  }
  log(`The GUI is already running for ${dir}`);
  log(`Open ${address}/?token=${token}`);
  if (options.open) {
    await openBrowser(`${address}/?token=${token}`);
  }
  return true;
}

function parseArgs(args) {
  const result = { dir: undefined, port: DEFAULT_PORT, portExplicit: false, open: true, midi: process.platform !== 'win32', service: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      console.log(USAGE);
      process.exit(0);
    }
    else if (arg === '--port') {
      result.port = Number(args[++i]);
      result.portExplicit = true;
      if (!Number.isInteger(result.port) || result.port < 0 || result.port > 65535) {
        console.error(`Invalid port.\n\n${USAGE}`);
        process.exit(1);
      }
    }
    else if (arg === '--no-open') {
      result.open = false;
    }
    else if (arg === '--service') {
      result.service = true;
      result.open = false;
    }
    else if (arg === '--no-midi') {
      result.midi = false;
    }
    else if (arg === '--midi') {
      result.midi = true;
    }
    else if (arg.startsWith('-')) {
      console.error(`Unknown option ${arg}\n\n${USAGE}`);
      process.exit(1);
    }
    else {
      result.dir = arg;
    }
  }
  return result;
}

function openBrowser(url) {
  const [command, args] = process.platform === 'darwin'
    ? ['open', [url]]
    : process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : ['xdg-open', [url]];
  return new Promise(resolve => {
    childProcess.execFile(command, args, err => {
      if (err) {
        log('Could not open a browser automatically; open the link above.');
      }
      resolve();
    });
  });
}
