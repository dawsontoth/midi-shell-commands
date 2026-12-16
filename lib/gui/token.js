import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TOKEN_PATTERN = /^[\w-]{32,}$/;

/**
 * Where the GUI keeps its key. It stays the same across restarts, so a browser that opened
 * the GUI once can come back to http://127.0.0.1:<port> without the link.
 */
export function guiTokenPath() {
  const configDir = process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support', 'midi-shell-commands')
    : process.platform === 'win32'
      ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'midi-shell-commands')
      : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'midi-shell-commands');
  return path.join(configDir, 'gui-token');
}

export function readToken(filePath = guiTokenPath()) {
  try {
    const token = fs.readFileSync(filePath, 'utf8').trim();
    return TOKEN_PATTERN.test(token) ? token : null;
  }
  catch {
    return null;
  }
}

/**
 * Returns the saved key, creating it (readable only by you) the first time.
 */
export function loadOrCreateToken(filePath = guiTokenPath()) {
  const existing = readToken(filePath);
  if (existing) {
    return existing;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const token = crypto.randomBytes(24).toString('base64url');
  try {
    // Replace a damaged file, but never race another process that is creating one right now.
    fs.rmSync(filePath, { force: true });
    fs.writeFileSync(filePath, `${token}\n`, { mode: 0o600, flag: 'wx' });
    return token;
  }
  catch (e) {
    const winner = e.code === 'EEXIST' && readToken(filePath);
    if (winner) {
      return winner;
    }
    throw e;
  }
}
