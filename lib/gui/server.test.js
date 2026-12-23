import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeAtem } from '../../tests/fake-atem.js';
import { createScriptsStore } from './scripts-store.js';
import { createGuiServer } from './server.js';

const token = 'test-token-123';
let dir;
let server;
let base;
let opened;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msc-server-'));
  opened = [];
  server = createGuiServer({
    store: createScriptsStore(dir),
    token,
    getServiceStatus: async () => ({ supported: true, installed: true, running: true, pid: 42, watchDir: dir }),
    midiMonitor: { inputs: () => ['Test Input'] },
    openPath: (...args) => opened.push(args),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  server.closeEventStreams();
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});

function api(method, url, body, headers = {}) {
  return fetch(base + url, {
    method,
    headers: {
      Cookie: `msc_session_${server.address().port}=${token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe('GUI server', () => {
  it('exchanges the one-time link for a session cookie', async () => {
    const res = await fetch(`${base}/?token=${token}`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('set-cookie')).toBe(`msc_session_${server.address().port}=test-token-123; HttpOnly; SameSite=Strict; Path=/; Max-Age=34560000`);

    const wrong = await fetch(`${base}/?token=nope`, { redirect: 'manual' });
    expect(wrong.headers.get('set-cookie')).toBeNull();
  });

  it('serves the page and the shared triggers module', async () => {
    expect((await fetch(`${base}/`)).status).toBe(200);
    const triggers = await fetch(`${base}/triggers.js`);
    expect(triggers.headers.get('content-type')).toMatch(/javascript/);
    expect(await triggers.text()).toMatch(/export function parseTrigger/);
  });

  it('requires the session cookie for the API', async () => {
    expect((await fetch(`${base}/api/state`)).status).toBe(401);
    expect((await fetch(`${base}/api/state`, { headers: { Cookie: `msc_session_${server.address().port}=wrong-token-12` } })).status).toBe(401);
  });

  it('rejects other origins and JSON-less writes', async () => {
    const crossSite = await api('POST', '/api/run', { file: 'x' }, { Origin: 'https://evil.example' });
    expect(crossSite.status).toBe(403);
    const form = await api('POST', '/api/scripts', undefined, { 'Content-Type': 'text/plain' });
    expect(form.status).toBe(415);
  });

  it('sends localhost pages to 127.0.0.1, so one cookie covers both', async () => {
    const http = await import('node:http');
    const port = server.address().port;
    const location = await new Promise(resolve => {
      http.get({ host: '127.0.0.1', port, path: `/?token=${token}`, headers: { Host: `localhost:${port}` } },
        res => resolve([res.statusCode, res.headers.location, res.headers['set-cookie']]));
    });
    expect(location).toEqual([302, `http://127.0.0.1:${port}/?token=${token}`, undefined]);
  });

  it('rejects requests for other host names (DNS rebinding)', async () => {
    const http = await import('node:http');
    const status = await new Promise(resolve => {
      http.get({ host: '127.0.0.1', port: server.address().port, path: '/api/state', headers: { Host: 'evil.example', Cookie: `msc_session_${server.address().port}=${token}` } },
        res => resolve(res.statusCode));
    });
    expect(status).toBe(403);
  });

  it('creates, reads, runs, and trashes scripts', async () => {
    const created = await api('POST', '/api/scripts', {
      trigger: { type: 'noteon', note: 10, channel: 13, velocity: 37 },
      name: 'Communion message',
      body: 'echo posted',
    });
    expect(created.status).toBe(200);
    expect((await created.json()).file).toBe('noteon.10.13.37.sh');

    const state = await (await api('GET', '/api/state')).json();
    expect(state.dir).toBe(dir);
    expect(state.service.pid).toBe(42);
    expect(state.midi).toEqual({ enabled: true, inputs: ['Test Input'] });
    expect(state.scripts.map(s => s.name)).toEqual(['Communion message']);

    const run = await (await api('POST', '/api/run', { file: 'noteon.10.13.37.sh' })).json();
    expect(run).toMatchObject({ ok: true, stdout: 'posted\n' });

    const conflict = await api('POST', '/api/scripts', { trigger: { type: 'noteon', note: 10, channel: 13, velocity: 37 }, body: '' });
    expect(conflict.status).toBe(409);

    const missing = await api('GET', '/api/scripts/noteon.99.sh');
    expect(missing.status).toBe(404);

    const removed = await api('DELETE', '/api/scripts/noteon.10.13.37.sh', {});
    expect(await removed.json()).toEqual({ trashedTo: path.join('.trash', 'noteon.10.13.37.sh') });

    const settings = await api('POST', '/api/settings', { slackWebhookUrl: 'https://hooks.slack.com/services/a/b/c' });
    expect(await settings.json()).toEqual({ slackWebhookUrl: 'https://hooks.slack.com/services/a/b/c', atemAddress: '' });

    const unbound = await (await api('POST', '/api/scripts', { trigger: null, kind: 'slack', text: 'Hi' })).json();
    expect(unbound.file).toBe('unbound.slack-hi.sh');
    const bound = await api('POST', `/api/scripts/${unbound.file}/trigger`, { trigger: { type: 'noteon', note: 3, channel: null, velocity: null } });
    expect((await bound.json()).file).toBe('noteon.3.sh');

    await api('POST', '/api/reveal', {});
    expect(opened).toEqual([[dir, undefined]]);
  });

  it('converts curl posts to Slack commands', async () => {
    const hook = 'https://hooks.slack.com/services/a/b/c';
    const legacy = text => `curl -X POST -H 'Content-type: application/json' --data '{"text":"${text}"}' ${hook}\n`;
    fs.writeFileSync(path.join(dir, 'noteon.2.13.37.sh'), legacy('Two'), { mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'noteon.3.13.37.sh'), legacy('Three'), { mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'noteon.4.13.37.sh'), legacy('Four'), { mode: 0o700 });

    const one = await (await api('POST', '/api/scripts/noteon.2.13.37.sh/convert', {})).json();
    expect(one).toMatchObject({ file: 'noteon.2.13.37.sh', kind: 'slack', text: 'Two', backup: path.join('.trash', 'noteon.2.13.37.sh') });

    const all = await (await api('POST', '/api/convert-all', {})).json();
    expect(all).toEqual({ converted: ['noteon.3.13.37.sh', 'noteon.4.13.37.sh'], skipped: [] });

    const state = await (await api('GET', '/api/state')).json();
    expect(state.settings.slackWebhookUrl).toBe(hook);
    expect(state.scripts.map(s => [s.kind, s.text])).toEqual([['slack', 'Two'], ['slack', 'Three'], ['slack', 'Four']]);

    const again = await api('POST', '/api/scripts/noteon.2.13.37.sh/convert', {});
    expect(again.status).toBe(400);
  });

  it('streams events to the page', async () => {
    const res = await api('GET', '/api/events');
    const reader = res.body.getReader();
    await reader.read();
    server.broadcast('midi', { msg: { _type: 'noteon', note: 1 }, matches: [] });
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toBe('event: midi\ndata: {"msg":{"_type":"noteon","note":1},"matches":[]}\n\n');
    await reader.cancel();
  });

  it('checks an ATEM address without changing the switcher', async () => {
    const fake = await startFakeAtem();
    const found = await api('POST', '/api/atem/check', { address: fake.address });
    expect(found.status).toBe(200);
    expect(await found.json()).toMatchObject({ name: 'Fake ATEM', program: 1, preview: 2 });
    expect(fake.commands).toEqual([]);
    await fake.close();

    expect((await api('POST', '/api/atem/check', { address: '' })).status).toBe(400);
    expect((await api('POST', '/api/atem/check', { address: 'http://x' })).status).toBe(400);
  });

  it('rejects a test velocity MIDI couldn\'t send', async () => {
    const run = await api('POST', '/api/run', { draft: { body: 'echo "$MIDI_VELOCITY"' }, velocity: 200 });
    expect(run.status).toBe(400);
    const ok = await api('POST', '/api/run', { draft: { body: 'echo "$MIDI_VELOCITY"' }, velocity: 20 });
    expect((await ok.json()).stdout).toBe('20\n');
  });
});
