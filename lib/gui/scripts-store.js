import childProcess from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { formatAtem, normalizeAtem, parseAtem } from '../atem/actions.js';
import { isIgnoredRelease } from '../is-ignored-release.js';
import { mapMessageToFileNames } from '../map-message-to-file-names.js';
import { scriptEnv } from '../script-env.js';
import { composeScript, isBinary, parseScript, readScriptInfo, usesVelocity } from '../script-metadata.js';
import { baseNameOf, extensionOf, formatTrigger, parseTrigger, validateTrigger } from '../triggers.js';
import {
  buildBody,
  defaultName,
  detectSlackPost,
  normalizeKind,
  readSettingsFile,
  SETTINGS_FILE,
  shellQuote,
  validateAtemAddress,
  validateCommand,
  validateSlackUrl,
  writeSettingsFile,
} from './command-kinds.js';

export const TRASH_DIR = '.trash';
// Commands without a MIDI binding yet. The daemon never matches these names.
export const UNBOUND_PREFIX = 'unbound.';
const MAX_SCRIPT_BYTES = 1024 * 1024;
const RUN_TIMEOUT_MS = 30 * 1000;
const RUN_MAX_OUTPUT = 256 * 1024;
// Scripts with no shebang run under /bin/sh, so they count as shell scripts too.
const SHELL_SHEBANG = /^(?:$|#!\s*\/(?:usr\/)?bin\/(?:env\s+)?(?:ba|z|da)?sh\b)/;

export class StoreError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * Reads and writes the scripts in one directory, the same way the daemon sees them.
 */
export function createScriptsStore(dir, { runPath } = {}) {
  dir = path.resolve(dir);
  const settingsPath = path.join(dir, SETTINGS_FILE);

  function resolveFile(file) {
    if (!isSafeFileName(file)) {
      throw new StoreError(`Not a valid script file name: ${file}`);
    }
    return path.join(dir, file);
  }

  function existingFile(file) {
    const filePath = resolveFile(file);
    let stat;
    try {
      stat = fs.statSync(filePath);
    }
    catch {
      throw new StoreError(`${file} no longer exists.`, 404);
    }
    if (!stat.isFile()) {
      throw new StoreError(`${file} is not a file.`, 400);
    }
    return { filePath, stat };
  }

  function readText(filePath, stat) {
    if (stat.size > MAX_SCRIPT_BYTES) {
      return null;
    }
    const content = fs.readFileSync(filePath, 'utf8');
    return isBinary(content) ? null : content;
  }

  function describe(file, settings = readSettings()) {
    const { filePath, stat } = existingFile(file);
    const base = baseNameOf(file);
    const trigger = parseTrigger(base);
    const content = readText(filePath, stat);
    const parsed = content === null ? parseScript('') : parseScript(content);
    let problem = trigger ? validateTrigger(trigger) : null;
    // "noteon.72" looks right, but the daemon drops everything after the last dot, so it never fires.
    const suggestedTrigger = trigger ? null : parseTrigger(file);
    if (suggestedTrigger) {
      problem = 'This file has no extension, so it never runs. Save it here to add one.';
    }
    let kind = normalizeKind(parsed.kind);
    const atem = parseAtem(parsed.atem);
    if (validateCommand({ kind, text: parsed.text, url: parsed.url, atem })) {
      kind = 'shell';
    }
    const unbound = isUnbound(file);
    const slackPost = kind === 'shell' && content !== null && (trigger || unbound) ? slackPostIn(parsed) : null;
    return {
      file,
      base,
      trigger,
      unbound,
      suggestedTrigger,
      problem,
      name: parsed.name,
      description: parsed.description,
      kind,
      text: parsed.text,
      url: parsed.url,
      atem: kind === 'atem' ? atem : null,
      usesVelocity: usesVelocity(parsed.body),
      shebang: parsed.shebang,
      body: parsed.body,
      editable: content !== null,
      executable: (stat.mode & 0o111) !== 0,
      modified: stat.mtimeMs,
      // A hand-written curl post to Slack that could become a "slack" command.
      convertible: slackPost && {
        kind: 'slack',
        text: slackPost.text,
        webhook: !settings.slackWebhookUrl ? 'unset' : settings.slackWebhookUrl === slackPost.webhookUrl ? 'same' : 'different',
      },
    };
  }

  function slackPostIn(parsed) {
    return SHELL_SHEBANG.test(parsed.shebang) ? detectSlackPost(parsed.body) : null;
  }

  function list() {
    const files = fs.readdirSync(dir).filter(f => f[0] !== '.').sort();
    const settings = readSettings();
    const scripts = [];
    for (const file of files) {
      try {
        scripts.push(describe(file, settings));
      }
      catch {
        // Directories, files removed mid-scan, unreadable files: not scripts.
      }
    }
    const bound = scripts.filter(s => s.trigger);
    for (const script of scripts) {
      script.overlaps = script.trigger
        ? bound.filter(other => other !== script && triggersOverlap(script.trigger, other.trigger)).map(other => other.file)
        : [];
    }
    return scripts;
  }

  function read(file) {
    return describe(file);
  }

  /**
   * Fills in what a command needs before it is written: a name, and for generated kinds, the script itself.
   */
  function prepare({ name = '', description = '', kind, text = '', url = '', atem, shebang = '#!/bin/bash', body = '' }) {
    kind = normalizeKind(kind);
    atem = normalizeAtem(atem ?? {});
    const problem = validateCommand({ kind, text, url, atem });
    if (problem) {
      throw new StoreError(problem);
    }
    if (kind !== 'shell') {
      shebang = '#!/bin/bash';
      body = buildBody({ kind, text, url, atem });
    }
    else {
      text = '';
      url = '';
    }
    return {
      name: name.trim() || defaultName({ kind, text, url, atem, body }),
      description,
      kind: kind === 'shell' ? '' : kind,
      text,
      url: url.trim(),
      atem: kind === 'atem' ? formatAtem(atem) : '',
      shebang,
      body,
    };
  }

  /**
   * The file a command should live in. Commands without a trigger get an "unbound." name.
   */
  function targetFile({ trigger, extension, name, currentFile }) {
    if (trigger) {
      const problem = validateTrigger(trigger);
      if (problem) {
        throw new StoreError(problem);
      }
      const file = formatTrigger(trigger) + extension;
      if (file !== currentFile && fs.existsSync(resolveFile(file))) {
        const other = describe(file);
        throw new StoreError(`${other.name ? `“${other.name}”` : file} already uses this trigger. Pick a different one, or change that command first.`, 409);
      }
      return file;
    }
    if (currentFile && isUnbound(currentFile)) {
      return currentFile;
    }
    const slug = slugify(name);
    for (let i = 1; ; i++) {
      const file = `${UNBOUND_PREFIX}${slug}${i > 1 ? `-${i}` : ''}${extension}`;
      if (file === currentFile || !fs.existsSync(resolveFile(file))) {
        return file;
      }
    }
  }

  function extensionFor(originalFile, shebang) {
    if (originalFile && (parseTrigger(baseNameOf(originalFile)) || isUnbound(originalFile))) {
      return extensionOf(originalFile);
    }
    return extensionForShebang(shebang);
  }

  /**
   * Creates or updates a command. Pass originalFile to update (and possibly rename) an existing one.
   * A null trigger means "no MIDI binding yet".
   */
  function save({ originalFile, trigger = null, ...fields }) {
    let original;
    if (originalFile) {
      original = existingFile(originalFile);
      if (readText(original.filePath, original.stat) === null) {
        // Binary or huge: only its trigger can change.
        return setTrigger(originalFile, trigger);
      }
    }
    const command = prepare(fields);
    const file = targetFile({
      trigger,
      extension: extensionFor(originalFile, command.shebang),
      name: command.name,
      currentFile: originalFile,
    });

    const content = composeScript({ ...command, fileName: file });
    const mode = original ? withExecuteBits(original.stat.mode & 0o777) : 0o700;
    writeAtomically(path.join(dir, file), content, mode);
    if (original && file !== originalFile) {
      fs.unlinkSync(original.filePath);
    }
    return describe(file);
  }

  /**
   * Binds a command to a trigger (or unbinds it, with null) by renaming it. Its contents are untouched.
   */
  function setTrigger(file, trigger) {
    const { filePath } = existingFile(file);
    const current = describe(file);
    const target = targetFile({
      trigger,
      extension: extensionFor(file, current.shebang),
      name: current.name || current.base,
      currentFile: file,
    });
    if (target !== file) {
      fs.renameSync(filePath, path.join(dir, target));
    }
    return describe(target);
  }

  /**
   * Moves a script into a hidden .trash folder (which the daemon ignores) rather than deleting it.
   */
  function remove(file) {
    const { filePath } = existingFile(file);
    const target = trashPathFor(file);
    fs.renameSync(filePath, target);
    return { trashedTo: path.relative(dir, target) };
  }

  function trashPathFor(file) {
    const trashDir = path.join(dir, TRASH_DIR);
    fs.mkdirSync(trashDir, { recursive: true });
    const target = path.join(trashDir, file);
    return fs.existsSync(target) ? `${target}.${new Date().toISOString().replace(/[:.]/g, '-')}` : target;
  }

  /**
   * Turns a hand-written curl post to Slack into a "slack" command with the same message and MIDI binding.
   * Its webhook URL becomes the shared one in Settings if none is set yet; the original is copied to .trash.
   */
  function convertToSlack(file) {
    const settings = readSettings();
    const script = describe(file, settings);
    const post = script.convertible && slackPostIn(script);
    if (!post) {
      throw new StoreError(`${script.name || file} isn't a plain curl post to a Slack webhook, so it can't be converted.`);
    }
    if (settings.slackWebhookUrl && settings.slackWebhookUrl !== post.webhookUrl) {
      throw new StoreError(`${script.name || file} posts to a different Slack webhook than the one in Settings, so it was left as it is.`, 409);
    }
    if (!settings.slackWebhookUrl) {
      saveSettings({ slackWebhookUrl: post.webhookUrl });
    }
    const backup = trashPathFor(file);
    fs.copyFileSync(path.join(dir, file), backup);
    const saved = save({
      originalFile: file,
      trigger: script.trigger,
      name: script.name,
      description: script.description,
      kind: 'slack',
      text: post.text,
    });
    return { ...saved, backup: path.relative(dir, backup) };
  }

  function convertAllToSlack() {
    const converted = [];
    const skipped = [];
    for (const script of list()) {
      if (!script.convertible) {
        continue;
      }
      try {
        converted.push(convertToSlack(script.file).file);
      }
      catch (e) {
        skipped.push({ file: script.file, reason: e.message });
      }
    }
    return { converted, skipped };
  }

  function makeExecutable(file) {
    const { filePath, stat } = existingFile(file);
    fs.chmodSync(filePath, withExecuteBits(stat.mode & 0o777));
    return describe(file);
  }

  /**
   * Runs a saved script, or an unsaved draft, the way the daemon would: "./file" from the scripts directory.
   * There is no real MIDI note, so a trigger (and a velocity, for scripts that use it) stands in for one.
   */
  async function run({ file, draft, trigger, velocity }) {
    let target = file;
    let tempPath;
    if (draft) {
      const command = prepare(draft);
      target = `.msc-test-${crypto.randomBytes(4).toString('hex')}${extensionForShebang(command.shebang)}`;
      tempPath = path.join(dir, target);
      fs.writeFileSync(tempPath, composeScript({ ...command, fileName: target }), { mode: 0o700 });
    }
    else {
      trigger = describe(file).trigger;
    }
    const msg = {
      _type: trigger?.type,
      note: trigger?.note,
      channel: trigger?.channel,
      velocity: velocity ?? trigger?.velocity,
    };

    const started = Date.now();
    try {
      return await new Promise(resolve => {
        const env = scriptEnv(msg, runPath ? { ...process.env, PATH: runPath } : process.env);
        childProcess.exec(`./${shellQuote(target)}`, {
          cwd: dir,
          env,
          timeout: RUN_TIMEOUT_MS,
          maxBuffer: RUN_MAX_OUTPUT,
        }, (err, stdout, stderr) => {
          resolve({
            ok: !err,
            code: err ? (typeof err.code === 'number' ? err.code : null) : 0,
            signal: err?.signal || null,
            timedOut: Boolean(err?.killed && err?.signal),
            stdout: String(stdout),
            stderr: String(stderr),
            durationMs: Date.now() - started,
          });
        });
      });
    }
    finally {
      if (tempPath) {
        fs.rmSync(tempPath, { force: true });
      }
    }
  }

  function readSettings() {
    try {
      return readSettingsFile(fs.readFileSync(settingsPath, 'utf8'));
    }
    catch {
      return readSettingsFile('');
    }
  }

  /**
   * Changes the settings given and keeps the rest.
   */
  function saveSettings(changes) {
    const settings = { ...readSettings(), ...changes };
    const slackWebhookUrl = String(settings.slackWebhookUrl).trim();
    const atemAddress = String(settings.atemAddress).trim();
    const problem = validateSlackUrl(slackWebhookUrl) || validateAtemAddress(atemAddress);
    if (problem) {
      throw new StoreError(problem);
    }
    // The webhook URL is a secret: only you can read this file.
    writeAtomically(settingsPath, writeSettingsFile({ slackWebhookUrl, atemAddress }), 0o600);
    return readSettings();
  }

  /**
   * The files the daemon would run for a MIDI message, most specific first.
   */
  function matchesFor(msg) {
    const names = mapMessageToFileNames(msg);
    return fs.readdirSync(dir)
      .filter(f => f[0] !== '.' && names.includes(baseNameOf(f)))
      .filter(f => !isIgnoredRelease(msg, readScriptInfo(path.join(dir, f)), baseNameOf(f) === names[0]))
      .sort((a, b) => names.indexOf(baseNameOf(a)) - names.indexOf(baseNameOf(b)));
  }

  function watch(onChange) {
    let timer;
    let watcher;
    try {
      watcher = fs.watch(dir, { persistent: false }, () => {
        clearTimeout(timer);
        timer = setTimeout(onChange, 150);
      });
    }
    catch {
      return () => {};
    }
    return () => {
      clearTimeout(timer);
      watcher.close();
    };
  }

  function writeAtomically(filePath, content, mode) {
    const tempPath = path.join(dir, `.${path.basename(filePath)}.${crypto.randomBytes(4).toString('hex')}.tmp`);
    fs.writeFileSync(tempPath, content, { mode });
    fs.chmodSync(tempPath, mode);
    fs.renameSync(tempPath, filePath);
  }

  return {
    dir,
    list,
    read,
    save,
    setTrigger,
    remove,
    convertToSlack,
    convertAllToSlack,
    makeExecutable,
    run,
    readSettings,
    saveSettings,
    matchesFor,
    watch,
  };
}

/**
 * Whether one MIDI message could run both triggers, e.g. noteon.10 and noteon.10.13.37.
 */
export function triggersOverlap(a, b) {
  const loose = (x, y) => x === null || y === null || x === y;
  return a.type === b.type && a.note === b.note && loose(a.channel, b.channel) && loose(a.velocity, b.velocity);
}

export function isSafeFileName(file) {
  return typeof file === 'string'
    && file.length > 0
    && file.length < 256
    && !file.startsWith('.')
    && !/[/\\\0]/.test(file);
}

export function isUnbound(file) {
  return baseNameOf(file).startsWith(UNBOUND_PREFIX);
}

export function extensionForShebang(shebang = '') {
  if (/\bpython/.test(shebang)) {
    return '.py';
  }
  if (/\b(node|nodejs|deno|bun)\b/.test(shebang)) {
    return '.js';
  }
  if (/\bruby\b/.test(shebang)) {
    return '.rb';
  }
  if (/\bosascript\b/.test(shebang)) {
    return '.applescript';
  }
  return '.sh';
}

function slugify(name) {
  return String(name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'command';
}

/**
 * Adds an execute bit wherever there is a read bit: 600 → 700, 644 → 755.
 */
function withExecuteBits(mode) {
  return mode | 0o100 | ((mode & 0o044) >> 2);
}
