import { ATEM_ACTIONS, describeAtem, validateAtem, VELOCITY } from '../atem/actions.js';

/*
 * The kinds of command the GUI can build for you. A "shell" command is whatever you type;
 * the others are generated from a few fields, which are kept in the script's @text / @url / @atem comments.
 */

export const KINDS = ['shell', 'slack', 'get', 'atem'];

// Shared settings live next to the scripts, hidden so the daemon never runs them.
export const SETTINGS_FILE = '.midi-shell-commands.env';
const LOAD_SETTINGS = `[ -f "$(dirname "$0")/${SETTINGS_FILE}" ] && . "$(dirname "$0")/${SETTINGS_FILE}"`;

const SLACK_URL_PATTERN = /^https:\/\/hooks\.slack\.com\/services\/[^\s'"]+$/;
const HTTP_URL_PATTERN = /^https?:\/\/[^\s]+$/;
// An IP address or host name, with a port if it isn't the usual one.
const ATEM_ADDRESS_PATTERN = /^[a-z0-9]([a-z0-9.-]{0,252})(:\d{1,5})?$/i;

export function normalizeKind(kind) {
  return KINDS.includes(kind) ? kind : 'shell';
}

/**
 * Returns a problem with the command's fields, or null.
 */
export function validateCommand({ kind, text, url, atem }) {
  if (kind === 'slack' && !String(text ?? '').trim()) {
    return 'Type the message to post in Slack.';
  }
  if (kind === 'get' && !HTTP_URL_PATTERN.test(String(url ?? '').trim())) {
    return 'Enter a URL starting with http:// or https://.';
  }
  if (kind === 'atem') {
    return validateAtem(atem);
  }
  return null;
}

export function validateSlackUrl(url) {
  if (!url) {
    return null;
  }
  return SLACK_URL_PATTERN.test(url) ? null : 'Use a Slack webhook URL like https://hooks.slack.com/services/T000/B000/XXXX.';
}

export function validateAtemAddress(address) {
  if (!address) {
    return null;
  }
  return ATEM_ADDRESS_PATTERN.test(address) ? null : 'Use the ATEM\'s IP address, like 192.168.10.240.';
}

/**
 * The script body for a generated command.
 */
export function buildBody({ kind, text = '', url = '', atem }) {
  if (kind === 'slack') {
    const payload = JSON.stringify({ text });
    return [
      '# Generated from @text above. The webhook URL is shared by every Slack command; change it in the GUI\'s Settings.',
      LOAD_SETTINGS,
      'if [ -z "$SLACK_WEBHOOK_URL" ]; then',
      '  echo "No Slack webhook URL is set. Add one in midi-shell-commands-gui Settings." >&2',
      '  exit 1',
      'fi',
      `curl -sS -f --max-time 15 -X POST -H 'Content-type: application/json' --data ${shellQuote(payload)} "$SLACK_WEBHOOK_URL"`,
    ].join('\n');
  }
  if (kind === 'get') {
    return [
      '# Generated from @url above.',
      `curl -sS -f --max-time 30 ${shellQuote(url.trim())}`,
    ].join('\n');
  }
  if (kind === 'atem') {
    const input = !ATEM_ACTIONS[atem.action].takesInput ? '' : atem.input === VELOCITY ? ' "$MIDI_VELOCITY"' : ` ${atem.input}`;
    return [
      '# Generated from @atem above. The switcher\'s address is shared by every ATEM command; change it in the GUI\'s Settings.',
      LOAD_SETTINGS,
      'if [ -z "$ATEM_ADDRESS" ]; then',
      '  echo "No ATEM address is set. Add one in midi-shell-commands-gui Settings." >&2',
      '  exit 1',
      'fi',
      `"\${MIDI_SHELL_COMMANDS_ATEM:-midi-shell-commands-atem}" "$ATEM_ADDRESS" ${atem.action}${input}`,
    ].join('\n');
  }
  throw new Error(`No generated body for ${kind} commands.`);
}

/**
 * A name for a command added without one.
 */
export function defaultName({ kind, text = '', url = '', atem, body = '' }) {
  if (kind === 'slack') {
    return `Slack: ${shorten(text)}`;
  }
  if (kind === 'get') {
    try {
      const parsed = new URL(url.trim());
      return `GET ${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
    }
    catch {
      return `GET ${shorten(url)}`;
    }
  }
  if (kind === 'atem') {
    return `ATEM: ${describeAtem(atem)}`;
  }
  const firstLine = body.split('\n').map(l => l.trim()).find(l => l && !l.startsWith('#'));
  return firstLine ? shorten(firstLine) : 'New command';
}

/**
 * Recognizes a hand-written Slack post, so it can become a "slack" command:
 *
 *   curl -X POST -H 'Content-type: application/json' --data '{"text":"Hi"}' https://hooks.slack.com/services/…
 *
 * Returns { text, webhookUrl } only when the script does nothing else, otherwise null.
 */
export function detectSlackPost(body) {
  const lines = String(body ?? '')
    .replace(/\r/g, '')
    .replace(/\\\n/g, ' ')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'));
  if (lines.length !== 1) {
    return null;
  }
  const words = shellWords(lines[0]);
  if (!words || words[0] !== 'curl') {
    return null;
  }

  let data = null;
  let webhookUrl = null;
  for (let i = 1; i < words.length; i++) {
    let option = words[i];
    let value;
    const long = /^(--[a-z-]+)=(.*)$/s.exec(option);
    const short = /^(-[XHdm])(.+)$/s.exec(option);
    if (long) {
      [, option, value] = long;
    }
    else if (short) {
      [, option, value] = short;
    }
    if (/^-[sSfL]+$/.test(option) || ['--silent', '--show-error', '--fail', '--location'].includes(option)) {
      continue;
    }
    if (!option.startsWith('-')) {
      if (webhookUrl !== null) {
        return null;
      }
      webhookUrl = option;
      continue;
    }
    if (value === undefined) {
      value = words[++i];
      if (value === undefined) {
        return null;
      }
    }
    if (option === '-X' || option === '--request') {
      if (value.toUpperCase() !== 'POST') {
        return null;
      }
    }
    else if (option === '-H' || option === '--header') {
      if (!/^content-type:\s*application\/json\s*$/i.test(value)) {
        return null;
      }
    }
    else if (['-d', '--data', '--data-raw', '--data-binary'].includes(option)) {
      if (data !== null || (option !== '--data-raw' && value.startsWith('@'))) {
        return null;
      }
      data = value;
    }
    else if (!['-m', '--max-time', '--connect-timeout'].includes(option) || !/^\d+(\.\d+)?$/.test(value)) {
      return null;
    }
  }

  if (data === null || !webhookUrl || !SLACK_URL_PATTERN.test(webhookUrl)) {
    return null;
  }
  let payload;
  try {
    payload = JSON.parse(data);
  }
  catch {
    return null;
  }
  // Anything besides "text" (blocks, channel, username…) would be lost, so leave those alone.
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
    || Object.keys(payload).join() !== 'text' || typeof payload.text !== 'string' || !payload.text.trim()) {
    return null;
  }
  return { text: payload.text, webhookUrl };
}

/**
 * Splits one simple shell command line into words. Returns null for anything with pipes, redirects,
 * variables, globs or other syntax where the words alone wouldn't say what the line does.
 */
function shellWords(line) {
  const words = [];
  let word = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === ' ' || c === '\t') {
      if (word !== null) {
        words.push(word);
        word = null;
      }
    }
    else if (c === '\'') {
      const end = line.indexOf('\'', i + 1);
      if (end < 0) {
        return null;
      }
      word = (word ?? '') + line.slice(i + 1, end);
      i = end;
    }
    else if (c === '"') {
      let text = '';
      let j = i + 1;
      for (; j < line.length && line[j] !== '"'; j++) {
        if (line[j] === '$' || line[j] === '`') {
          return null;
        }
        if (line[j] === '\\' && '"\\'.includes(line[j + 1] ?? '')) {
          j++;
        }
        text += line[j];
      }
      if (j >= line.length) {
        return null;
      }
      word = (word ?? '') + text;
      i = j;
    }
    else if (c === '\\') {
      if (i + 1 >= line.length) {
        return null;
      }
      word = (word ?? '') + line[++i];
    }
    else if (c === '#' && word === null) {
      break;
    }
    else if (/[|&;<>()$`*?[\]{}]/.test(c)) {
      return null;
    }
    else {
      word = (word ?? '') + c;
    }
  }
  if (word !== null) {
    words.push(word);
  }
  return words;
}

export function readSettingsFile(content) {
  const read = variable => {
    const match = new RegExp(`^${variable}=(.*)$`, 'm').exec(content || '');
    return match ? shellUnquote(match[1].trim()) : '';
  };
  return { slackWebhookUrl: read('SLACK_WEBHOOK_URL'), atemAddress: read('ATEM_ADDRESS') };
}

export function writeSettingsFile({ slackWebhookUrl = '', atemAddress = '' }) {
  return [
    '# Settings for midi-shell-commands, managed by midi-shell-commands-gui.',
    '# Generated scripts in this folder read these values when they run.',
    `SLACK_WEBHOOK_URL=${shellQuote(slackWebhookUrl)}`,
    `ATEM_ADDRESS=${shellQuote(atemAddress)}`,
    '',
  ].join('\n');
}

export function shellQuote(value) {
  return `'${String(value).replace(/'/g, '\'\\\'\'')}'`;
}

function shellUnquote(value) {
  if (value.startsWith('\'') && value.endsWith('\'')) {
    return value.slice(1, -1).replace(/'\\''/g, '\'');
  }
  if (value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1);
  }
  return value;
}

function shorten(text, max = 50) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
