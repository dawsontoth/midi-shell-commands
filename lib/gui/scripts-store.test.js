import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeAtem } from '../../tests/fake-atem.js';
import { createScriptsStore, isSafeFileName, triggersOverlap } from './scripts-store.js';

let dir;
let store;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msc-store-'));
  store = createScriptsStore(dir);
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const trigger = { type: 'noteon', note: 0, channel: 13, velocity: 37 };

describe('scripts store', () => {
  it('creates an executable script named after its trigger', () => {
    const saved = store.save({ trigger, name: 'Start recording', body: 'echo "record" | nc 10.1.32.129 9993' });
    expect(saved.file).toBe('noteon.0.13.37.sh');
    expect(saved.name).toBe('Start recording');
    expect(saved.executable).toBe(true);
    expect(fs.readFileSync(path.join(dir, saved.file), 'utf8'))
      .toBe('#!/bin/bash\n# @name Start recording\necho "record" | nc 10.1.32.129 9993\n');
  });

  it('lists commands and other files, flagging problems', () => {
    fs.writeFileSync(path.join(dir, 'README.txt'), 'hi');
    fs.writeFileSync(path.join(dir, 'noteon.72'), 'say 72', { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'noteon.72.0.sh'), 'say hi', { mode: 0o644 });
    fs.writeFileSync(path.join(dir, 'noteon.72.0.py'), 'print(1)', { mode: 0o755 });
    fs.writeFileSync(path.join(dir, '.hidden.sh'), 'nope');
    fs.mkdirSync(path.join(dir, 'folder'));

    const scripts = store.list();
    expect(scripts.map(s => s.file)).toEqual(['README.txt', 'noteon.72', 'noteon.72.0.py', 'noteon.72.0.sh']);
    const byFile = Object.fromEntries(scripts.map(s => [s.file, s]));
    expect(byFile['README.txt'].trigger).toBeNull();
    expect(byFile['noteon.72'].trigger).toBeNull();
    expect(byFile['noteon.72'].suggestedTrigger).toEqual({ type: 'noteon', note: 72, channel: null, velocity: null });
    expect(byFile['noteon.72'].problem).toMatch(/no extension/);
    expect(byFile['noteon.72.0.sh'].executable).toBe(false);
    expect(byFile['noteon.72.0.sh'].overlaps).toEqual(['noteon.72.0.py']);
  });

  it('renames the file when the trigger changes and keeps its extension and permissions', () => {
    fs.writeFileSync(path.join(dir, 'noteon.1.py'), '#!/usr/bin/env python3\nprint(1)\n', { mode: 0o600 });
    const saved = store.save({ originalFile: 'noteon.1.py', trigger: { type: 'noteoff', note: 2, channel: null, velocity: null }, name: 'Py', shebang: '#!/usr/bin/env python3', body: 'print(2)' });
    expect(saved.file).toBe('noteoff.2.py');
    expect(fs.existsSync(path.join(dir, 'noteon.1.py'))).toBe(false);
    expect(fs.statSync(path.join(dir, 'noteoff.2.py')).mode & 0o777).toBe(0o700);
  });

  it('adds an extension when fixing an extensionless trigger file', () => {
    fs.writeFileSync(path.join(dir, 'noteon.72'), 'say 72', { mode: 0o755 });
    const saved = store.save({ originalFile: 'noteon.72', trigger: { type: 'noteon', note: 72, channel: null, velocity: null }, shebang: '', body: 'say 72' });
    expect(saved.file).toBe('noteon.72.sh');
    expect(fs.readdirSync(dir)).toEqual(['noteon.72.sh']);
  });

  it('refuses to overwrite another script with the same trigger', () => {
    store.save({ trigger, name: 'First', body: 'echo 1' });
    expect(() => store.save({ trigger, name: 'Second', body: 'echo 2' })).toThrow(/First/);
  });

  it('rejects invalid triggers and unsafe file names', () => {
    expect(() => store.save({ trigger: { type: 'noteon', note: 200 }, body: '' })).toThrow(/Note/);
    expect(() => store.read('../etc/passwd')).toThrow(/valid/);
    expect(isSafeFileName('.trash')).toBe(false);
    expect(isSafeFileName('a/b')).toBe(false);
    expect(isSafeFileName('noteon.1.sh')).toBe(true);
  });

  it('moves deleted scripts to a hidden trash folder', () => {
    store.save({ trigger, body: 'echo 1' });
    expect(store.remove('noteon.0.13.37.sh')).toEqual({ trashedTo: path.join('.trash', 'noteon.0.13.37.sh') });
    store.save({ trigger, body: 'echo 2' });
    expect(store.remove('noteon.0.13.37.sh').trashedTo).toMatch(/^\.trash\/noteon\.0\.13\.37\.sh\.\d{4}/);
    expect(store.list()).toEqual([]);
  });

  it('makes scripts executable', () => {
    fs.writeFileSync(path.join(dir, 'noteon.1.sh'), 'echo', { mode: 0o644 });
    expect(store.makeExecutable('noteon.1.sh').executable).toBe(true);
    expect(fs.statSync(path.join(dir, 'noteon.1.sh')).mode & 0o777).toBe(0o755);
  });

  it('runs saved scripts and drafts from the scripts folder', async () => {
    store.save({ trigger, body: 'echo "in $(basename "$PWD")"; echo oops >&2' });
    const result = await store.run({ file: 'noteon.0.13.37.sh' });
    expect(result).toMatchObject({ ok: true, code: 0, stdout: `in ${path.basename(dir)}\n`, stderr: 'oops\n' });

    const failed = await store.run({ draft: { shebang: '#!/bin/bash', body: 'exit 3' } });
    expect(failed).toMatchObject({ ok: false, code: 3 });
    expect(fs.readdirSync(dir)).toEqual(['noteon.0.13.37.sh']);
  });

  it('finds the scripts a MIDI message would run, most specific first', () => {
    for (const file of ['noteon.0.sh', 'noteon.0.13.37.sh', 'noteon.0.13.sh', 'noteon.0.12.sh', 'noteoff.0.sh']) {
      fs.writeFileSync(path.join(dir, file), 'echo');
    }
    expect(store.matchesFor({ _type: 'noteon', note: 0, channel: 13, velocity: 37 }))
      .toEqual(['noteon.0.13.37.sh', 'noteon.0.13.sh', 'noteon.0.sh']);
  });
});

describe('commands without a binding', () => {
  it('saves them under an unbound name, then binds and unbinds by renaming', () => {
    const saved = store.save({ trigger: null, name: 'Start recording', body: 'echo record' });
    expect(saved).toMatchObject({ file: 'unbound.start-recording.sh', unbound: true, trigger: null });
    expect(store.save({ trigger: null, name: 'Start recording', body: 'echo again' }).file).toBe('unbound.start-recording-2.sh');

    const bound = store.setTrigger('unbound.start-recording.sh', { type: 'noteon', note: 0, channel: 13, velocity: 37 });
    expect(bound).toMatchObject({ file: 'noteon.0.13.37.sh', unbound: false, name: 'Start recording' });
    expect(fs.readFileSync(path.join(dir, 'noteon.0.13.37.sh'), 'utf8')).toContain('echo record');

    expect(() => store.setTrigger('unbound.start-recording-2.sh', { type: 'noteon', note: 0, channel: 13, velocity: 37 }))
      .toThrow(/Start recording/);

    expect(store.setTrigger('noteon.0.13.37.sh', null).file).toBe('unbound.start-recording.sh');
  });

  it('keeps an unbound file name when it is edited', () => {
    store.save({ trigger: null, name: 'One', body: 'echo 1' });
    expect(store.save({ originalFile: 'unbound.one.sh', trigger: null, name: 'Renamed', body: 'echo 2' }).file).toBe('unbound.one.sh');
  });

  it('is never matched by MIDI', () => {
    store.save({ trigger: null, name: 'noteon 1', body: 'echo' });
    expect(store.matchesFor({ _type: 'noteon', note: 1, channel: 0, velocity: 1 })).toEqual([]);
  });

  it('names commands added without a name', () => {
    expect(store.save({ trigger: null, kind: 'slack', text: 'We are taking communion now.' }).name).toBe('Slack: We are taking communion now.');
    expect(store.save({ trigger: null, kind: 'get', url: 'https://example.com/api/start?x=1' }).name).toBe('GET example.com/api/start');
    expect(store.save({ trigger: null, body: 'echo "record" | nc 10.1.32.129 9993' }).name).toBe('echo "record" | nc 10.1.32.129 9993');
  });
});

describe('Slack and web request commands', () => {
  let bin;

  beforeEach(() => {
    // A stand-in curl that prints what it was asked to do.
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'msc-bin-'));
    fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\nfor a in "$@"; do printf "[%s]" "$a"; done\n', { mode: 0o755 });
    store = createScriptsStore(dir, { runPath: `${bin}:/usr/bin:/bin` });
  });

  afterEach(() => {
    fs.rmSync(bin, { recursive: true, force: true });
  });

  it('posts the message to the shared webhook URL', async () => {
    const saved = store.save({ trigger, kind: 'slack', text: 'It\'s "communion" time', name: 'Communion' });
    expect(saved).toMatchObject({ kind: 'slack', text: 'It\'s "communion" time', file: 'noteon.0.13.37.sh' });

    const missing = await store.run({ file: saved.file });
    expect(missing).toMatchObject({ ok: false, code: 1 });
    expect(missing.stderr).toMatch(/No Slack webhook URL/);

    store.saveSettings({ slackWebhookUrl: 'https://hooks.slack.com/services/a/b/c' });
    const result = await store.run({ file: saved.file });
    expect(result.ok).toBe(true);
    expect(result.stdout).toContain('[--data][{"text":"It\'s \\"communion\\" time"}][https://hooks.slack.com/services/a/b/c]');

    // Changing the URL affects every Slack command without rewriting them.
    store.saveSettings({ slackWebhookUrl: 'https://hooks.slack.com/services/x/y/z' });
    expect((await store.run({ file: saved.file })).stdout).toContain('[https://hooks.slack.com/services/x/y/z]');
  });

  it('sends GET requests', async () => {
    const saved = store.save({ trigger, kind: 'get', url: 'https://example.com/go?a=1&b=2' });
    expect(saved).toMatchObject({ kind: 'get', url: 'https://example.com/go?a=1&b=2' });
    const result = await store.run({ file: saved.file });
    expect(result.stdout).toBe('[-sS][-f][--max-time][30][https://example.com/go?a=1&b=2]');
  });

  it('test-runs drafts of generated commands', async () => {
    const result = await store.run({ draft: { kind: 'get', url: 'https://example.com/draft' } });
    expect(result.stdout).toContain('[https://example.com/draft]');
  });

  it('validates the fields of generated commands', () => {
    expect(() => store.save({ trigger, kind: 'slack', text: '  ' })).toThrow(/message/);
    expect(() => store.save({ trigger, kind: 'get', url: 'ftp://nope' })).toThrow(/URL/);
  });

  it('turns a generated command back into a terminal command', () => {
    store.save({ trigger, kind: 'get', url: 'https://example.com' });
    const saved = store.save({ originalFile: 'noteon.0.13.37.sh', trigger, kind: 'shell', body: 'echo hi' });
    expect(saved).toMatchObject({ kind: 'shell', url: '', body: 'echo hi' });
  });
});

describe('converting curl posts to Slack commands', () => {
  const HOOK = 'https://hooks.slack.com/services/T000/B000/XXXX';
  const legacy = (text, hook = HOOK) => `curl -X POST -H 'Content-type: application/json' --data '{"text":"${text}"}' ${hook}\n\n`;

  it('flags plain curl posts, and whether their webhook matches Settings', () => {
    fs.writeFileSync(path.join(dir, 'noteon.2.13.37.sh'), legacy('The sermon has started!'), { mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'noteon.0.13.37.sh'), 'echo "record" | nc 10.1.32.129 9993', { mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'post.sh'), legacy('Not bound'), { mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'noteon.3.0.py'), `#!/usr/bin/env python3\n${legacy('python')}`, { mode: 0o700 });

    const byFile = () => Object.fromEntries(store.list().map(s => [s.file, s]));
    expect(byFile()['noteon.2.13.37.sh'].convertible).toEqual({ kind: 'slack', text: 'The sermon has started!', webhook: 'unset' });
    expect(byFile()['noteon.0.13.37.sh'].convertible).toBeNull();
    expect(byFile()['post.sh'].convertible).toBeNull();
    expect(byFile()['noteon.3.0.py'].convertible).toBeNull();

    store.saveSettings({ slackWebhookUrl: HOOK });
    expect(byFile()['noteon.2.13.37.sh'].convertible.webhook).toBe('same');
    store.saveSettings({ slackWebhookUrl: 'https://hooks.slack.com/services/T111/B111/YYYY' });
    expect(byFile()['noteon.2.13.37.sh'].convertible.webhook).toBe('different');
  });

  it('keeps the message and binding, moves the webhook to Settings, and backs up the original', () => {
    const original = legacy('We are taking communion now.');
    fs.writeFileSync(path.join(dir, 'noteon.10.13.37.sh'), original, { mode: 0o700 });

    const converted = store.convertToSlack('noteon.10.13.37.sh');
    expect(converted.file).toBe('noteon.10.13.37.sh');
    expect(converted.kind).toBe('slack');
    expect(converted.text).toBe('We are taking communion now.');
    expect(converted.name).toBe('Slack: We are taking communion now.');
    expect(converted.convertible).toBeNull();
    expect(converted.backup).toBe('.trash/noteon.10.13.37.sh');
    expect(store.readSettings().slackWebhookUrl).toBe(HOOK);
    expect(fs.readFileSync(path.join(dir, '.trash/noteon.10.13.37.sh'), 'utf8')).toBe(original);
    const content = fs.readFileSync(path.join(dir, 'noteon.10.13.37.sh'), 'utf8');
    expect(content).toContain('"$SLACK_WEBHOOK_URL"');
    expect(content).not.toContain(HOOK);
    expect(fs.statSync(path.join(dir, 'noteon.10.13.37.sh')).mode & 0o777).toBe(0o700);
  });

  it('converts everything it can in one go, skipping posts to other webhooks', () => {
    const other = 'https://hooks.slack.com/services/T111/B111/YYYY';
    fs.writeFileSync(path.join(dir, 'noteon.2.13.37.sh'), legacy('Two'), { mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'noteon.3.13.37.sh'), legacy('Three'), { mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'noteon.4.13.37.sh'), legacy('Four', other), { mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'unbound.later.sh'), legacy('Later'), { mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'noteon.0.13.37.sh'), 'echo "record" | nc 10.1.32.129 9993', { mode: 0o700 });

    const result = store.convertAllToSlack();
    expect(result.converted).toEqual(['noteon.2.13.37.sh', 'noteon.3.13.37.sh', 'unbound.later.sh']);
    expect(result.skipped).toEqual([{ file: 'noteon.4.13.37.sh', reason: expect.stringMatching(/different Slack webhook/) }]);
    expect(store.read('noteon.0.13.37.sh').kind).toBe('shell');
    expect(store.read('noteon.4.13.37.sh').kind).toBe('shell');
    expect(store.read('unbound.later.sh').text).toBe('Later');
    expect(() => store.convertToSlack('noteon.0.13.37.sh')).toThrow(/isn't a plain curl post/);
  });

  it('posts the same message after converting', async () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'msc-bin-'));
    fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\nfor a in "$@"; do printf "%s\\n" "$a"; done\n', { mode: 0o755 });
    const runStore = createScriptsStore(dir, { runPath: `${bin}:/usr/bin:/bin` });
    try {
      fs.writeFileSync(path.join(dir, 'noteon.5.13.37.sh'), legacy('PARENTS INCOMING SOON!'), { mode: 0o700 });
      const before = await runStore.run({ file: 'noteon.5.13.37.sh' });
      runStore.convertToSlack('noteon.5.13.37.sh');
      const after = await runStore.run({ file: 'noteon.5.13.37.sh' });
      const dataOf = out => out.split('\n')[out.split('\n').indexOf('--data') + 1];
      const urlOf = out => out.trim().split('\n').at(-1);
      expect(after.ok).toBe(true);
      expect(JSON.parse(dataOf(after.stdout))).toEqual(JSON.parse(dataOf(before.stdout)));
      expect(urlOf(after.stdout)).toBe(urlOf(before.stdout));
    }
    finally {
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe('settings', () => {
  it('stores the Slack webhook privately next to the scripts', () => {
    expect(store.readSettings()).toEqual({ slackWebhookUrl: '', atemAddress: '' });
    store.saveSettings({ slackWebhookUrl: ' https://hooks.slack.com/services/a/b/c ' });
    expect(store.readSettings()).toEqual({ slackWebhookUrl: 'https://hooks.slack.com/services/a/b/c', atemAddress: '' });
    const file = path.join(dir, '.midi-shell-commands.env');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(file, 'utf8')).toContain('SLACK_WEBHOOK_URL=\'https://hooks.slack.com/services/a/b/c\'');
    expect(store.list()).toEqual([]);
  });

  it('rejects URLs that are not Slack webhooks', () => {
    expect(() => store.saveSettings({ slackWebhookUrl: 'https://example.com/x' })).toThrow(/hooks\.slack\.com/);
    expect(() => store.saveSettings({ slackWebhookUrl: 'https://hooks.slack.com/services/a\'b' })).toThrow();
  });
});

describe('ATEM commands', () => {
  let fake;
  beforeEach(async () => {
    fake = await startFakeAtem();
  });
  afterEach(() => fake.close());

  it('writes a script that takes the input from the velocity', () => {
    const saved = store.save({ kind: 'atem', atem: { action: 'program' }, trigger: { ...trigger, velocity: null } });
    expect(saved).toMatchObject({
      file: 'noteon.0.13.sh',
      name: 'ATEM: Set program input from velocity',
      kind: 'atem',
      atem: { action: 'program', input: 'velocity' },
      usesVelocity: true,
    });
    const content = fs.readFileSync(path.join(dir, saved.file), 'utf8');
    expect(content).toContain('# @kind atem\n# @atem program velocity\n');
    expect(content).toMatch(/"\$ATEM_ADDRESS" program "\$MIDI_VELOCITY"\n$/);
  });

  it('runs with a test velocity, a fixed input, or no input', async () => {
    store.saveSettings({ atemAddress: fake.address });
    const file = store.save({ kind: 'atem', atem: { action: 'preview' } }).file;
    const result = await store.run({ file, velocity: 3 });
    expect(result).toMatchObject({ ok: true, stdout: 'Set preview input to 3 (Secondary) on Fake ATEM\n' });
    expect(await store.run({ draft: { kind: 'atem', atem: { action: 'program', input: '2' } } })).toMatchObject({ ok: true });
    expect(await store.run({ draft: { kind: 'atem', atem: { action: 'cut' } } })).toMatchObject({ ok: true, stdout: 'Cut on Fake ATEM\n' });
    expect(fake.commands).toEqual(['CPvI 00000003', 'CPgI 00000002', 'DCut 00000000']);
  });

  it('explains what is missing', async () => {
    const draft = { kind: 'atem', atem: { action: 'program' } };
    expect((await store.run({ draft, velocity: 1 })).stderr).toContain('No ATEM address is set');
    store.saveSettings({ atemAddress: fake.address });
    expect((await store.run({ draft })).stderr).toContain('No input number');
    expect((await store.run({ draft, velocity: 45 })).stderr).toContain('no input 45');
    expect(() => store.save({ kind: 'atem', atem: { action: 'explode' } })).toThrow(/Pick what/);
    expect(() => store.save({ kind: 'atem', atem: { action: 'program', input: '3; ls' } })).toThrow(/whole number/);
    expect(fake.commands).toEqual([]);
  });

  it('is not matched by a key release', () => {
    store.save({ kind: 'atem', atem: { action: 'cut' }, trigger: { type: 'noteon', note: 5, channel: 1, velocity: null } });
    const msg = { _type: 'noteon', note: 5, channel: 1 };
    expect(store.matchesFor({ ...msg, velocity: 100 })).toEqual(['noteon.5.1.sh']);
    expect(store.matchesFor({ ...msg, velocity: 0 })).toEqual([]);
  });

  it('keeps each setting when another changes', () => {
    store.saveSettings({ slackWebhookUrl: 'https://hooks.slack.com/services/a/b/c' });
    store.saveSettings({ atemAddress: ' 10.0.0.5 ' });
    expect(store.readSettings()).toEqual({ slackWebhookUrl: 'https://hooks.slack.com/services/a/b/c', atemAddress: '10.0.0.5' });
    for (const atemAddress of ['http://10.0.0.5', '-h', '10.0.0.5; ls', 'a b']) {
      expect(() => store.saveSettings({ atemAddress }), atemAddress).toThrow(/IP address/);
    }
  });
});

describe('triggersOverlap', () => {
  const t = (type, note, channel = null, velocity = null) => ({ type, note, channel, velocity });
  it('matches when one MIDI message would run both', () => {
    expect(triggersOverlap(t('noteon', 10), t('noteon', 10, 13, 37))).toBe(true);
    expect(triggersOverlap(t('noteon', 10, 13), t('noteon', 10, 13, 37))).toBe(true);
    expect(triggersOverlap(t('noteon', 10, 13, 37), t('noteon', 10, 13, 37))).toBe(true);
  });
  it('does not match different events', () => {
    expect(triggersOverlap(t('noteon', 10, 13), t('noteon', 10, 12))).toBe(false);
    expect(triggersOverlap(t('noteon', 10, 13, 37), t('noteon', 10, 13, 38))).toBe(false);
    expect(triggersOverlap(t('noteon', 10), t('noteoff', 10))).toBe(false);
    expect(triggersOverlap(t('noteon', 10), t('noteon', 11))).toBe(false);
  });
});
