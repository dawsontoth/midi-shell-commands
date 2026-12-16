import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadOrCreateToken, readToken } from './token.js';

let dir;
let file;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msc-token-'));
  file = path.join(dir, 'config', 'gui-token');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('GUI token', () => {
  it('creates a private key once and keeps it', () => {
    expect(readToken(file)).toBeNull();
    const token = loadOrCreateToken(file);
    expect(token).toMatch(/^[\w-]{32}$/);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    expect(loadOrCreateToken(file)).toBe(token);
    expect(readToken(file)).toBe(token);
  });

  it('replaces a damaged key file', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'short\n');
    const token = loadOrCreateToken(file);
    expect(token).not.toBe('short');
    expect(readToken(file)).toBe(token);
  });
});
