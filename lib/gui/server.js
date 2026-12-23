import childProcess from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAtem } from '../atem/client.js';
import { validateAtemAddress } from './command-kinds.js';
import { StoreError } from './scripts-store.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  // Shared with the daemon, so the browser validates and names triggers exactly the same way.
  '/triggers.js': ['../../triggers.js', 'text/javascript; charset=utf-8'],
  '/atem-actions.js': ['../../atem/actions.js', 'text/javascript; charset=utf-8'],
};
// Browsers share cookies across ports, so each port gets its own: GUIs for different machines
// (say, one reached through an SSH tunnel) can't log each other out.
export function sessionCookieName(port) {
  return `msc_session_${port}`;
}
// The key survives restarts (see token.js), so the browser can keep it: open the link once, then bookmark the port.
const COOKIE_MAX_AGE = 400 * 24 * 60 * 60;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

/**
 * The GUI's HTTP server. It only answers on loopback, and every /api call needs the session cookie,
 * which is set by opening the link that midi-shell-commands-gui prints (and opens) once. Host and Origin checks keep other
 * websites (including DNS-rebinding tricks) from driving it.
 */
export function createGuiServer({ store, token, getServiceStatus, midiMonitor, openPath = defaultOpenPath }) {
  const clients = new Set();
  const tokenBuffer = Buffer.from(token);

  const server = http.createServer((req, res) => {
    handle(req, res).catch(err => {
      const status = err instanceof StoreError ? err.status : 500;
      sendJson(res, status, { error: err.message || 'Something went wrong.' });
    });
  });

  function allowedHosts() {
    const port = server.address()?.port;
    return [`127.0.0.1:${port}`, `localhost:${port}`];
  }

  function hasSession(req) {
    const cookie = parseCookies(req.headers.cookie)[sessionCookieName(server.address()?.port)];
    if (!cookie) {
      return false;
    }
    const given = Buffer.from(cookie);
    return given.length === tokenBuffer.length && crypto.timingSafeEqual(given, tokenBuffer);
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const host = req.headers.host || '';
    if (!allowedHosts().includes(host)) {
      return sendJson(res, 403, { error: 'Unexpected host.' });
    }

    if (req.method === 'GET' && STATIC_FILES[url.pathname]) {
      // Cookies belong to a host name, so keep everyone on one of them: a bookmark of either works.
      if (host.startsWith('localhost:')) {
        res.writeHead(302, { Location: `http://127.0.0.1:${server.address().port}${req.url}` });
        return res.end();
      }
      if (url.searchParams.has('token')) {
        if (url.searchParams.get('token') === token) {
          res.setHeader('Set-Cookie', `${sessionCookieName(server.address().port)}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${COOKIE_MAX_AGE}`);
        }
        res.writeHead(302, { Location: '/' });
        return res.end();
      }
      const [file, type] = STATIC_FILES[url.pathname];
      res.writeHead(200, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': 'default-src \'self\'; frame-ancestors \'none\'',
      });
      return res.end(fs.readFileSync(path.join(PUBLIC_DIR, file)));
    }

    if (!url.pathname.startsWith('/api/')) {
      return sendJson(res, 404, { error: 'Not found.' });
    }
    const origin = req.headers.origin;
    if (origin && !allowedHosts().some(h => origin === `http://${h}`)) {
      return sendJson(res, 403, { error: 'Unexpected origin.' });
    }
    if (!hasSession(req)) {
      return sendJson(res, 401, { error: 'This browser hasn\'t opened the GUI yet. Run midi-shell-commands-gui in Terminal to open it here.' });
    }
    if (req.method !== 'GET' && !String(req.headers['content-type']).startsWith('application/json')) {
      return sendJson(res, 415, { error: 'Expected JSON.' });
    }

    const route = `${req.method} ${url.pathname}`;
    const fileMatch = /^\/api\/scripts\/([^/]+)(\/[a-z-]+)?$/.exec(url.pathname);

    if (route === 'GET /api/state') {
      return sendJson(res, 200, await state());
    }
    if (route === 'GET /api/events') {
      return openEventStream(req, res);
    }
    if (route === 'POST /api/scripts') {
      const saved = store.save(await readJson(req));
      broadcast('scripts', {});
      return sendJson(res, 200, saved);
    }
    if (route === 'POST /api/settings') {
      const settings = store.saveSettings(await readJson(req));
      return sendJson(res, 200, settings);
    }
    if (route === 'POST /api/atem/check') {
      return sendJson(res, 200, await checkAtem(await readJson(req)));
    }
    if (route === 'POST /api/convert-all') {
      const result = store.convertAllToSlack();
      broadcast('scripts', {});
      return sendJson(res, 200, result);
    }
    if (route === 'POST /api/run') {
      const { velocity, ...request } = await readJson(req);
      if (velocity !== undefined && !(Number.isInteger(velocity) && velocity >= 0 && velocity <= 127)) {
        throw new StoreError('Velocity must be a whole number from 0 to 127.');
      }
      return sendJson(res, 200, await store.run({ ...request, velocity }));
    }
    if (route === 'POST /api/reveal') {
      const { file } = await readJson(req);
      openPath(store.dir, file ? store.read(file).file : undefined);
      return sendJson(res, 200, {});
    }
    if (fileMatch) {
      const file = decodeURIComponent(fileMatch[1]);
      const action = fileMatch[2];
      if (req.method === 'GET' && !action) {
        return sendJson(res, 200, store.read(file));
      }
      if (req.method === 'DELETE' && !action) {
        const result = store.remove(file);
        broadcast('scripts', {});
        return sendJson(res, 200, result);
      }
      if (req.method === 'POST' && action === '/trigger') {
        const { trigger = null } = await readJson(req);
        const result = store.setTrigger(file, trigger);
        broadcast('scripts', {});
        return sendJson(res, 200, result);
      }
      if (req.method === 'POST' && action === '/convert') {
        const result = store.convertToSlack(file);
        broadcast('scripts', {});
        return sendJson(res, 200, result);
      }
      if (req.method === 'POST' && action === '/make-executable') {
        const result = store.makeExecutable(file);
        broadcast('scripts', {});
        return sendJson(res, 200, result);
      }
    }
    return sendJson(res, 404, { error: 'Not found.' });
  }

  // Only looks: it connects, reads the inputs and disconnects.
  async function checkAtem({ address = '' }) {
    address = String(address).trim();
    const problem = address ? validateAtemAddress(address) : 'Enter the ATEM\'s IP address first.';
    if (problem) {
      throw new StoreError(problem);
    }
    try {
      return await readAtem(address);
    }
    catch (e) {
      throw new StoreError(e.message, 502);
    }
  }

  async function state() {
    return {
      dir: store.dir,
      scripts: store.list(),
      settings: store.readSettings(),
      service: await getServiceStatus(),
      midi: midiMonitor ? { enabled: true, inputs: midiMonitor.inputs() } : { enabled: false, inputs: [] },
    };
  }

  function openEventStream(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    });
    res.write(': connected\n\n');
    clients.add(res);
    const keepAlive = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => {
      clearInterval(keepAlive);
      clients.delete(res);
    });
  }

  function broadcast(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of clients) {
      client.write(payload);
    }
  }

  server.broadcast = broadcast;
  server.closeEventStreams = () => {
    for (const client of clients) {
      client.end();
    }
    clients.clear();
  };
  return server;
}

function sendJson(res, status, body) {
  if (res.headersSent) {
    return res.end();
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new StoreError('Request is too large.', 413);
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  }
  catch {
    throw new StoreError('Request is not valid JSON.');
  }
}

function parseCookies(header = '') {
  const cookies = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) {
      cookies[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
  }
  return cookies;
}

function defaultOpenPath(dir, file) {
  if (process.platform !== 'darwin') {
    return;
  }
  const args = file ? ['-R', path.join(dir, file)] : [dir];
  childProcess.execFile('open', args, () => {});
}
