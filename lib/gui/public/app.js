import { ATEM_ACTIONS, describeAtem, VELOCITY } from '/atem-actions.js';
import { formatTrigger, noteName, validateTrigger } from '/triggers.js';

const TEMPLATES = [
  { label: 'Send a TCP command (HyperDeck, etc.)', body: 'echo "record" | nc -w 2 192.168.1.50 9993' },
  { label: 'Send a UDP message', body: 'printf "go" | nc -u -w 1 192.168.1.50 7000' },
  { label: 'POST to a webhook', body: 'curl -sS -f -X POST https://example.com/webhook' },
  { label: 'Run a macOS Shortcut', body: 'shortcuts run "My Shortcut"' },
  { label: 'Press a keyboard shortcut', body: 'osascript -e \'tell application "System Events" to keystroke "r" using {command down}\'' },
  { label: 'Open an app or URL', body: 'open -a "Safari" "https://example.com"' },
  { label: 'Speak some text', body: 'say "Recording started"' },
];

const KIND_LABELS = { shell: 'Terminal', slack: 'Slack', get: 'GET', atem: 'ATEM' };
const QUICK_PLACEHOLDERS = {
  shell: 'Command, e.g. echo "record" | nc 10.1.32.129 9993',
  slack: 'Message, e.g. We are taking communion now.',
  get: 'URL, e.g. https://example.com/api/start',
};
const TYPE_LABELS = { noteon: 'Note On', noteoff: 'Note Off' };
const MAX_FEED = 150;

const $ = id => document.getElementById(id);
const els = {
  folder: $('folder'),
  service: $('service'),
  banner: $('banner'),
  quickAdd: $('quick-add'),
  quickName: $('quick-name'),
  quickValue: $('quick-value'),
  quickAtem: $('quick-atem'),
  quickHint: $('quick-hint'),
  search: $('search'),
  sort: $('sort'),
  list: $('command-list'),
  convertNotice: $('convert-notice'),
  empty: $('empty'),
  others: $('others'),
  otherList: $('other-list'),
  inputs: $('inputs'),
  feed: $('feed'),
  feedEmpty: $('feed-empty'),
  editor: $('editor'),
  form: $('editor-form'),
  title: $('editor-title'),
  name: $('f-name'),
  description: $('f-description'),
  text: $('f-text'),
  url: $('f-url'),
  slackHint: $('slack-hint'),
  atemAction: $('f-atem-action'),
  atemInput: $('f-atem-input'),
  atemInputField: $('f-atem-input-field'),
  atemInputHint: $('atem-input-hint'),
  atemHint: $('atem-hint'),
  type: $('f-type'),
  note: $('f-note'),
  noteName: $('f-note-name'),
  channel: $('f-channel'),
  velocity: $('f-velocity'),
  summary: $('trigger-summary'),
  learn: $('learn'),
  learnStatus: $('learn-status'),
  template: $('template'),
  shebang: $('f-shebang'),
  body: $('f-body'),
  readonlyNote: $('readonly-note'),
  runOutput: $('run-output'),
  runStatus: $('run-status'),
  runText: $('run-text'),
  formError: $('form-error'),
  deleteButton: $('delete'),
  testRun: $('test-run'),
  save: $('save'),
  settings: $('settings'),
  settingsForm: $('settings-form'),
  slackUrl: $('s-slack'),
  slackUrlHint: $('s-slack-hint'),
  atemAddress: $('s-atem'),
  atemAddressHint: $('s-atem-hint'),
  atemCheck: $('s-atem-check'),
  learnVelocity: $('s-learn-velocity'),
  settingsError: $('settings-error'),
  toast: $('toast'),
};

let state = {
  dir: '',
  scripts: [],
  settings: { slackWebhookUrl: '', atemAddress: '' },
  service: { supported: false },
  midi: { enabled: false, inputs: [] },
};
let editing = null;
// What the next MIDI note binds to: { target: 'editor' } or { target: 'card', file }.
let learning = null;
let feedCount = 0;
let listRenderPending = false;
let testVelocity = 1;

/* ---------- API ---------- */

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    showBanner(data.error, true);
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function load() {
  try {
    state = await api('GET', '/api/state');
    render();
  }
  catch {
    // The 401 banner (or a server that stopped) explains it.
  }
}

let loadTimer;
function loadSoon() {
  clearTimeout(loadTimer);
  loadTimer = setTimeout(load, 120);
}

/* ---------- Rendering helpers ---------- */

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) {
      continue;
    }
    if (key === 'class') {
      el.className = value;
    }
    else if (key.startsWith('on')) {
      el.addEventListener(key.slice(2), value);
    }
    else if (key in el && key !== 'list') {
      el[key] = value;
    }
    else {
      el.setAttribute(key, value === true ? '' : value);
    }
  }
  for (const child of children.flat()) {
    if (child !== undefined && child !== null && child !== false) {
      el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
  }
  return el;
}

function describeTrigger(t) {
  return [
    TYPE_LABELS[t.type],
    `note ${t.note}${noteName(t.note) ? ` (${noteName(t.note)})` : ''}`,
    t.channel === null ? 'any channel' : `channel ${t.channel}`,
    t.velocity === null ? 'any velocity' : `velocity ${t.velocity}`,
  ].join(', ');
}

function describeMessage(msg) {
  const ch = `ch ${msg.channel}`;
  switch (msg._type) {
    case 'noteon':
    case 'noteoff':
      return `${TYPE_LABELS[msg._type]} · note ${msg.note} (${noteName(msg.note)}) · ${ch} · vel ${msg.velocity}`;
    case 'cc':
      return `CC ${msg.controller} · ${ch} · value ${msg.value}`;
    case 'program':
      return `Program ${msg.number} · ${ch}`;
    case 'pitch':
      return `Pitch bend · ${ch} · ${msg.value}`;
    case 'poly aftertouch':
      return `Aftertouch · note ${msg.note} · ${ch} · ${msg.pressure}`;
    case 'channel aftertouch':
      return `Aftertouch · ${ch} · ${msg.pressure}`;
    default:
      return msg._type;
  }
}

function previewOf(script) {
  if (script.kind === 'slack') {
    return script.text;
  }
  if (script.kind === 'get') {
    return script.url;
  }
  if (script.kind === 'atem') {
    return `${describeAtem(script.atem)} (M/E 1)`;
  }
  if (!script.editable) {
    return '(not a text file)';
  }
  const lines = script.body.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#') && !l.startsWith('//'));
  if (!lines.length) {
    return '(empty)';
  }
  return lines.length > 1 ? `${lines[0]}  …` : lines[0];
}

function displayName(script) {
  return script.name || script.file;
}

// The velocity says which input to use, so the command has to run at any velocity.
function velocityIsInput(script) {
  return script?.kind === 'atem' && script.atem.input === VELOCITY;
}

function slackHost(url) {
  const match = /^https:\/\/hooks\.slack\.com\/services\/([^/]+)\//.exec(url || '');
  return match ? `hooks.slack.com/services/${match[1]}/…` : '';
}

/* ---------- Page ---------- */

function render() {
  renderHeader();
  renderQuickHint();
  renderConvertNotice();
  renderList();
  renderInputs();
  // Feed entries name the commands they matched; keep those names current after edits.
  const byFile = new Map(state.scripts.map(s => [s.file, s]));
  for (const button of els.feed.querySelectorAll('[data-match]')) {
    button.textContent = byFile.has(button.dataset.match) ? displayName(byFile.get(button.dataset.match)) : button.dataset.match;
  }
}

function renderHeader() {
  els.folder.textContent = state.dir;
  const s = state.service;
  let dotClass = '';
  let text;
  let hint = s.hint || '';
  if (!s.supported) {
    text = 'Background service: macOS only';
  }
  else if (!s.installed) {
    dotClass = 'warn';
    text = 'No background service';
  }
  else if (s.running) {
    dotClass = 'ok';
    text = 'Background service running';
    hint = `PID ${s.pid}`;
  }
  else {
    dotClass = 'bad';
    text = 'Background service stopped';
  }
  els.service.replaceChildren(h('span', { class: `dot ${dotClass}` }), text);
  els.service.title = hint;

  const problems = [];
  if (s.supported && s.installed && !s.running && s.hint) {
    problems.push(s.hint);
  }
  if (s.watchDir && s.watchDir !== state.dir) {
    problems.push(`The background service watches ${s.watchDir}, not this folder, so commands here won't run.`);
  }
  if (!els.banner.classList.contains('bad')) {
    els.banner.hidden = problems.length === 0;
    els.banner.replaceChildren(...problems.map(problem => h('div', {}, problem)));
  }
}

function showBanner(message, bad) {
  els.banner.hidden = false;
  els.banner.classList.toggle('bad', Boolean(bad));
  els.banner.textContent = message;
}

function quickKind() {
  return els.quickAdd.querySelector('input[name="quick-kind"]:checked').value;
}

function renderQuickHint() {
  const kind = quickKind();
  els.quickValue.hidden = kind === 'atem';
  els.quickAtem.hidden = kind !== 'atem';
  els.quickValue.placeholder = QUICK_PLACEHOLDERS[kind] || '';
  els.quickValue.classList.toggle('mono', kind !== 'slack');
  if (kind === 'slack' && !state.settings.slackWebhookUrl) {
    els.quickHint.replaceChildren('Slack messages need a webhook URL. ',
      h('button', { type: 'button', class: 'link', onclick: openSettings }, 'Add it in Settings'), '.');
  }
  else if (kind === 'atem' && !state.settings.atemAddress) {
    els.quickHint.replaceChildren('ATEM commands need the switcher\'s IP address. ',
      h('button', { type: 'button', class: 'link', onclick: openAtemSettings }, 'Add it in Settings'), '.');
  }
  else if (kind === 'atem' && ATEM_ACTIONS[els.quickAtem.value].takesInput) {
    els.quickHint.textContent = 'The note\'s velocity picks the input: velocity 3 is input 3. To always use the same one, click Edit after adding it.';
  }
  else {
    els.quickHint.textContent = 'Add as many as you like, then click Learn on each one and press a pad.';
  }
}

function sortedCommands() {
  const query = els.search.value.trim().toLowerCase();
  const commands = state.scripts.filter(s => s.trigger || s.unbound);
  const filtered = !query ? commands : commands.filter(s =>
    [s.name, s.description, s.file, s.body, s.text, s.url, s.atem ? describeAtem(s.atem) : '', s.trigger ? describeTrigger(s.trigger) : 'not bound']
      .join('\n').toLowerCase().includes(query));
  const byTrigger = (a, b) => triggerKey(a).localeCompare(triggerKey(b)) || displayName(a).localeCompare(displayName(b));
  if (els.sort.value === 'name') {
    return filtered.sort((a, b) => displayName(a).localeCompare(displayName(b)) || byTrigger(a, b));
  }
  return filtered.sort(byTrigger);
}

// Unbound commands sort first, so freshly added ones are right at the top, ready to learn.
function triggerKey(script) {
  const t = script.trigger;
  if (!t) {
    return '0';
  }
  const pad = n => (n === null ? '000' : String(n + 1).padStart(3, '0'));
  return `1.${t.type === 'noteon' ? 0 : 1}.${pad(t.note)}.${pad(t.channel)}.${pad(t.velocity)}`;
}

function renderList() {
  // Don't yank an inline field out from under someone mid-edit; render when they leave it.
  if (els.list.contains(document.activeElement) && document.activeElement.matches('input, select')) {
    listRenderPending = true;
    return;
  }
  listRenderPending = false;

  const commands = sortedCommands();
  const total = state.scripts.filter(s => s.trigger || s.unbound).length;
  els.list.replaceChildren(...commands.map(commandItem));

  els.empty.hidden = commands.length > 0;
  if (total === 0) {
    els.empty.replaceChildren(h('strong', {}, 'No commands yet'), 'Add one above.');
  }
  else {
    els.empty.replaceChildren(h('strong', {}, 'No matches'), `Nothing matches “${els.search.value}”.`);
  }

  const others = state.scripts.filter(s => !s.trigger && !s.unbound);
  els.others.hidden = others.length === 0;
  els.others.querySelector('summary').textContent =
    `${others.length} other ${others.length === 1 ? 'file' : 'files'} in this folder (never run by MIDI)`;
  els.otherList.replaceChildren(...others.map(otherItem));
}

// Hand-written curl posts to Slack that can become Slack commands (not ones using a different webhook).
function convertibleScripts() {
  return state.scripts.filter(s => s.convertible && s.convertible.webhook !== 'different');
}

function renderConvertNotice() {
  const count = convertibleScripts().length;
  els.convertNotice.hidden = count < 2;
  if (count >= 2) {
    els.convertNotice.replaceChildren(
      h('p', {}, `${count} commands post to Slack with a curl line. Convert them to Slack messages so you only see and edit the text; the webhook URL moves to Settings.`),
      h('button', { type: 'button', class: 'primary', onclick: convertAll }, 'Convert all'),
    );
  }
}

async function convertOne(script) {
  try {
    const hadWebhook = Boolean(state.settings.slackWebhookUrl);
    const result = await api('POST', `/api/scripts/${encodeURIComponent(script.file)}/convert`, {});
    toast(`Converted to a Slack message${hadWebhook ? '' : ', and saved its webhook URL in Settings'}. The original is in ${result.backup}.`);
    await load();
  }
  catch (e) {
    toast(e.message);
  }
}

async function convertAll() {
  const count = convertibleScripts().length;
  if (!confirm(`Convert ${count} commands to Slack messages?\n\nEach keeps its message and MIDI binding. The webhook URL moves to Settings, and the original scripts are copied to the .trash folder.`)) {
    return;
  }
  try {
    const { converted, skipped } = await api('POST', '/api/convert-all', {});
    await load();
    if (skipped.length) {
      alert(`Converted ${converted.length}. Left ${skipped.length} as they were:\n\n${skipped.map(s => `• ${s.reason}`).join('\n')}`);
    }
    else {
      toast(`Converted ${converted.length} commands to Slack messages. The originals are in .trash.`);
    }
  }
  catch (e) {
    toast(e.message);
    await load();
  }
}

function commandItem(script) {
  const badges = [];
  if (script.convertible && script.convertible.webhook !== 'different') {
    badges.push(h('span', { class: 'chip', title: 'Keeps the message and MIDI binding; the webhook URL moves to Settings' },
      'Plain curl post to Slack · ',
      h('button', { type: 'button', onclick: () => convertOne(script) }, 'Convert to Slack message')));
  }
  if (script.problem) {
    badges.push(h('span', { class: 'chip bad' }, `Never runs: ${script.problem}`));
  }
  if (!script.executable) {
    badges.push(h('span', { class: 'chip warn' }, 'Not executable · ',
      h('button', { type: 'button', onclick: () => makeExecutable(script.file) }, 'Fix')));
  }
  if (script.overlaps.length) {
    const names = script.overlaps.map(f => displayName(state.scripts.find(s => s.file === f) || { file: f }));
    badges.push(h('span', { class: 'chip warn', title: 'One press can run all of these' }, `Same press also runs: ${names.join(', ')}`));
  }
  if (script.kind === 'slack' && !state.settings.slackWebhookUrl) {
    badges.push(h('span', { class: 'chip warn' }, 'No Slack webhook set · ',
      h('button', { type: 'button', onclick: openSettings }, 'Settings')));
  }

  if (script.kind === 'atem' && !state.settings.atemAddress) {
    badges.push(h('span', { class: 'chip warn' }, 'No ATEM address set · ',
      h('button', { type: 'button', onclick: openAtemSettings }, 'Settings')));
  }

  const isLearning = learning?.target === 'card' && learning.file === script.file;
  return h('li', {
    class: `command${script.unbound ? ' unbound' : ''}${isLearning ? ' learning' : ''}`,
    'data-file': script.file,
  },
  h('div', { class: 'command-head' },
    h('span', { class: `kind kind-${script.kind}` }, KIND_LABELS[script.kind]),
    h('span', { class: script.name ? 'command-name' : 'command-name untitled' }, displayName(script)),
    h('span', { class: 'spacer' }),
    h('button', { type: 'button', class: 'small', onclick: () => runSaved(script) }, 'Run'),
    h('button', { type: 'button', class: 'small', onclick: () => openEditor(script) }, 'Edit'),
  ),
  script.description && h('div', { class: 'command-description' }, script.description),
  h('div', { class: `command-preview${['slack', 'atem'].includes(script.kind) ? ' prose' : ''}`, title: previewOf(script) }, previewOf(script)),
  bindingRow(script, isLearning),
  badges.length > 0 && h('div', { class: 'command-badges' }, badges),
  );
}

function bindingRow(script, isLearning) {
  const t = script.trigger || { type: 'noteon', note: null, channel: null, velocity: null };
  const fields = {};
  const numberInput = (key, max, placeholder, label) => (fields[key] = h('input', {
    type: 'number',
    min: 0,
    max,
    step: 1,
    value: t[key] ?? '',
    placeholder,
    'aria-label': label,
    onkeydown: event => event.key === 'Enter' && event.target.blur(),
  }));

  fields.type = h('select', { 'aria-label': 'Event', onchange: event => event.target.blur() },
    h('option', { value: 'noteon', selected: t.type === 'noteon' }, 'Note On'),
    h('option', { value: 'noteoff', selected: t.type === 'noteoff' }, 'Note Off'));
  const note = numberInput('note', 127, '–', 'Note');
  const channel = numberInput('channel', 15, 'any', 'Channel');
  const picksInput = velocityIsInput(script) && t.velocity === null;
  const velocity = numberInput('velocity', 127, picksInput ? 'input' : 'any', 'Velocity');
  velocity.disabled = t.channel === null || picksInput;
  if (velocity.disabled) {
    velocity.title = picksInput ? 'The velocity picks the ATEM input' : 'Pick a channel to match a velocity';
  }

  // Save once focus leaves the row, so stepping through numbers doesn't rename the file at every click.
  const row = h('div', {
    class: 'binding',
    onfocusout: event => {
      if (!row.contains(event.relatedTarget)) {
        saveInlineTrigger(script, fields);
      }
    },
  },
    h('span', { class: 'binding-label' }, 'MIDI'),
    script.unbound && !isLearning && h('span', { class: 'chip warn' }, 'Not bound yet'),
    fields.type,
    h('label', { class: 'mini' }, 'Note', note,
      h('span', { class: 'note-name' }, t.note !== null ? noteName(t.note) : '')),
    h('label', { class: 'mini' }, 'Ch', channel),
    h('label', { class: 'mini' }, 'Vel', velocity),
    h('span', { class: 'spacer' }),
    h('button', {
      type: 'button',
      class: `small learn-button${isLearning ? ' listening' : ''}`,
      onclick: () => toggleCardLearning(script.file),
    }, isLearning ? 'Press a pad… (Esc)' : 'Learn'),
    script.trigger && h('button', {
      type: 'button',
      class: 'small ghost',
      title: 'Remove the MIDI binding but keep the command',
      onclick: () => bindTrigger(script, null),
    }, 'Unbind'),
  );
  return row;
}

async function saveInlineTrigger(script, fields) {
  const num = el => (el.value.trim() === '' ? null : Number(el.value));
  const channel = num(fields.channel);
  const trigger = {
    type: fields.type.value,
    note: num(fields.note),
    channel,
    velocity: channel === null ? null : num(fields.velocity),
  };
  const before = script.trigger;
  if (before && ['type', 'note', 'channel', 'velocity'].every(key => before[key] === trigger[key])) {
    return renderPendingList();
  }
  if (trigger.note === null) {
    if (script.unbound) {
      return renderPendingList(); // Still waiting for a note.
    }
    toast('Every MIDI binding needs a note. Use Unbind to remove it.');
    return renderList();
  }
  const problem = validateTrigger(trigger);
  if (problem) {
    toast(problem);
    return renderList();
  }
  await bindTrigger(script, trigger);
}

function renderPendingList() {
  setTimeout(() => listRenderPending && renderList(), 0);
}

async function bindTrigger(script, trigger) {
  try {
    const saved = await api('POST', `/api/scripts/${encodeURIComponent(script.file)}/trigger`, { trigger });
    toast(trigger ? `${displayName(saved)} → ${describeTrigger(trigger)}` : `Unbound ${displayName(saved)}`);
  }
  catch (e) {
    toast(e.message);
  }
  await load();
}

function otherItem(script) {
  return h('li', {},
    h('span', { class: 'command-file' }, script.file),
    script.problem
      ? h('span', { class: 'chip bad' }, script.problem)
      : h('span', {}, 'Not a command'),
    script.editable && h('button', { type: 'button', class: 'link', onclick: () => openEditor(script) }, 'Make it a command'),
  );
}

function renderInputs() {
  const { enabled, inputs } = state.midi;
  if (!enabled) {
    els.inputs.replaceChildren(h('span', { class: 'dot' }), 'MIDI monitoring is off');
  }
  else if (!inputs.length) {
    els.inputs.replaceChildren(h('span', { class: 'dot warn' }), 'No MIDI inputs found. Plug one in; it will show up here.');
  }
  else {
    els.inputs.replaceChildren(h('span', { class: 'dot ok' }), `Listening to ${inputs.join(', ')}`);
  }
  els.learn.disabled = !enabled;
}

/* ---------- Quick add ---------- */

async function quickAdd(event) {
  event.preventDefault();
  const kind = quickKind();
  const value = kind === 'atem' ? els.quickAtem.value : els.quickValue.value.trim();
  if (!value) {
    els.quickValue.focus();
    return;
  }
  const command = { kind, name: els.quickName.value.trim(), trigger: null };
  if (kind === 'slack') {
    command.text = value;
  }
  else if (kind === 'get') {
    command.url = value;
  }
  else if (kind === 'atem') {
    command.atem = { action: value };
  }
  else {
    command.body = value;
  }
  try {
    const saved = await api('POST', '/api/scripts', command);
    els.quickName.value = '';
    els.quickValue.value = '';
    toast(`Added ${displayName(saved)}. Click Learn to bind it.`);
    await load();
    els.quickName.focus();
  }
  catch (e) {
    toast(e.message);
  }
}

/* ---------- Learning ---------- */

function toggleCardLearning(file) {
  if (learning?.target === 'card' && learning.file === file) {
    stopLearning();
    return;
  }
  stopLearning();
  learning = { target: 'card', file };
  if (!state.midi.inputs.length) {
    toast('No MIDI inputs found yet. Plug one in, then press a pad.');
  }
  renderList();
}

function stopLearning() {
  const wasCard = learning?.target === 'card';
  learning = null;
  els.learn.classList.remove('listening');
  els.learn.textContent = 'Learn from MIDI';
  if (wasCard) {
    renderList();
  }
}

function learnedTrigger(msg, anyVelocity = false) {
  const matchVelocity = !anyVelocity && localStorage.getItem('msc-learn-velocity') === 'true';
  return { type: msg._type, note: msg.note, channel: msg.channel, velocity: matchVelocity ? msg.velocity : null };
}

// Applies a learned note and returns what it was learned for.
function onLearn(msg) {
  const current = learning;
  stopLearning();
  if (current.target === 'card') {
    const script = state.scripts.find(s => s.file === current.file);
    if (script) {
      bindTrigger(script, learnedTrigger(msg, script.usesVelocity));
    }
    return script ? displayName(script) : 'a command';
  }
  const trigger = learnedTrigger(msg, draftUsesVelocity());
  els.type.value = trigger.type;
  els.note.value = trigger.note;
  els.channel.value = trigger.channel;
  els.velocity.value = trigger.velocity ?? '';
  updateTriggerSummary();
  els.learnStatus.replaceChildren(`Got ${describeMessage(msg)}. `);
  if (trigger.velocity === null && !draftUsesVelocity()) {
    offerExactVelocity(msg.velocity);
  }
  return els.name.value.trim() || 'the command being edited';
}

/* ---------- Live MIDI ---------- */

function onMidi({ msg, matches, at }) {
  const isNote = msg._type === 'noteon' || msg._type === 'noteoff';
  const pressed = msg._type === 'noteon' && msg.velocity > 0;
  let learnedFor = null;
  if (learning && (pressed || (msg._type === 'noteoff' && learning.target === 'editor' && els.type.value === 'noteoff'))) {
    learnedFor = onLearn(msg);
  }

  const byFile = new Map(state.scripts.map(s => [s.file, s]));
  let matchLine;
  if (learnedFor) {
    matchLine = h('div', { class: 'feed-matches' }, h('span', { class: 'none' }, `Learned for ${learnedFor}`));
  }
  else if (!isNote) {
    matchLine = h('div', { class: 'feed-matches' }, h('span', { class: 'none' }, 'Only notes can trigger commands'));
  }
  else if (matches.length) {
    matchLine = h('div', { class: 'feed-matches' }, '→', matches.map(file => h('button', {
      type: 'button',
      class: 'link',
      'data-match': file,
      onclick: () => {
        const script = state.scripts.find(s => s.file === file);
        if (script) {
          openEditor(script);
        }
      },
    }, byFile.has(file) ? displayName(byFile.get(file)) : file)));
  }
  else {
    matchLine = h('div', { class: 'feed-matches' },
      h('span', { class: 'none' }, 'No command'),
      h('button', {
        type: 'button',
        class: 'link',
        onclick: () => openEditor(null, { trigger: learnedTrigger(msg), velocity: msg.velocity }),
      }, 'Create…'));
  }

  const time = new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  const item = h('li', { class: isNote ? 'new' : 'new ignored' },
    h('div', { class: 'feed-line' },
      h('span', { class: 'feed-time' }, time),
      h('span', {}, describeMessage(msg)),
    ),
    matchLine,
    h('div', { class: 'feed-input', title: msg.input }, msg.input),
  );
  els.feed.prepend(item);
  feedCount++;
  while (els.feed.children.length > MAX_FEED) {
    els.feed.lastElementChild.remove();
  }
  els.feedEmpty.hidden = feedCount > 0;

  for (const file of matches) {
    const row = els.list.querySelector(`[data-file="${CSS.escape(file)}"]`);
    if (row) {
      row.classList.add('fired');
      setTimeout(() => row.classList.remove('fired'), 250);
    }
  }
}

/* ---------- Editor ---------- */

function editorKind() {
  return els.form.querySelector('input[name="f-kind"]:checked')?.value || 'shell';
}

function setEditorKind(kind) {
  els.form.querySelector(`input[name="f-kind"][value="${kind}"]`).checked = true;
  for (const section of els.form.querySelectorAll('.kind-fields')) {
    section.hidden = section.dataset.kind !== kind;
  }
  renderSlackHint();
  renderAtemFields();
  updateTriggerSummary();
}

function renderAtemFields() {
  const { takesInput } = ATEM_ACTIONS[els.atemAction.value];
  els.atemInputField.hidden = !takesInput;
  els.atemInputHint.hidden = !takesInput;
  const { atemAddress } = state.settings;
  els.atemHint.replaceChildren(
    atemAddress ? `Controls the ATEM at ${atemAddress} (shared by all ATEM commands). ` : 'No ATEM address yet. ',
    h('button', { type: 'button', class: 'link', onclick: openAtemSettings }, atemAddress ? 'Change' : 'Add it in Settings'),
  );
}

// Same question as script.usesVelocity, for what's in the editor now.
function draftUsesVelocity() {
  const command = readEditorCommand();
  return velocityIsInput(command) || (command.kind === 'shell' && /\bMIDI_VELOCITY\b/.test(command.body));
}

function renderSlackHint() {
  const host = slackHost(state.settings.slackWebhookUrl);
  els.slackHint.replaceChildren(
    host ? `Posts to ${host} (shared by all Slack commands). ` : 'No Slack webhook URL yet. ',
    h('button', { type: 'button', class: 'link', onclick: openSettings }, host ? 'Change' : 'Add it in Settings'),
  );
}

function openEditor(script, prefill = {}) {
  stopLearning();
  editing = script ? { originalFile: script.file, editable: script.editable } : { originalFile: null, editable: true };
  const trigger = script?.trigger || script?.suggestedTrigger || prefill.trigger || { type: 'noteon', note: null, channel: null, velocity: null };

  els.title.textContent = script ? displayName(script) : 'New command';
  els.name.value = script?.name || '';
  els.description.value = script?.description || '';
  els.text.value = script?.text || '';
  els.url.value = script?.url || '';
  els.atemAction.value = script?.atem?.action || 'program';
  els.atemInput.value = !script?.atem || script.atem.input === VELOCITY ? '' : script.atem.input;
  els.type.value = trigger.type;
  els.note.value = trigger.note ?? '';
  els.channel.value = trigger.channel ?? '';
  els.velocity.value = trigger.velocity ?? '';
  els.shebang.value = script ? (script.kind === 'shell' ? script.shebang : '#!/bin/bash') : '#!/bin/bash';
  els.body.value = script?.kind === 'shell' ? script.body : '';
  els.template.value = '';
  els.learnStatus.replaceChildren();
  if (prefill.velocity !== undefined && prefill.trigger?.velocity === null) {
    offerExactVelocity(prefill.velocity);
  }

  const editable = editing.editable;
  for (const el of [els.name, els.description, els.text, els.url, els.atemAction, els.atemInput, els.shebang, els.body, els.template, els.testRun,
    ...els.form.querySelectorAll('input[name="f-kind"]')]) {
    el.disabled = !editable;
  }
  els.readonlyNote.hidden = editable;
  els.deleteButton.hidden = !script;
  els.runOutput.hidden = true;
  els.formError.hidden = true;
  setEditorKind(script?.kind || 'shell');
  editing.snapshot = formSnapshot();

  els.editor.showModal();
  els.name.focus();
}

function formSnapshot() {
  return JSON.stringify([editorKind(), els.name.value, els.description.value, els.text.value, els.url.value,
    els.atemAction.value, els.atemInput.value, els.type.value, els.note.value, els.channel.value, els.velocity.value, els.shebang.value, els.body.value]);
}

function closeEditor() {
  if (editing && formSnapshot() !== editing.snapshot && !confirm('Discard your changes?')) {
    return;
  }
  stopLearning();
  editing = null;
  els.editor.close();
}

function readEditorTrigger() {
  const num = el => (el.value.trim() === '' ? null : Number(el.value));
  const note = num(els.note);
  if (note === null) {
    return null;
  }
  const channel = num(els.channel);
  return { type: els.type.value, note, channel, velocity: channel === null ? null : num(els.velocity) };
}

function readEditorCommand() {
  return {
    kind: editorKind(),
    name: els.name.value,
    description: els.description.value,
    text: els.text.value,
    url: els.url.value,
    atem: {
      action: els.atemAction.value,
      input: ATEM_ACTIONS[els.atemAction.value].takesInput ? els.atemInput.value.trim() || VELOCITY : '',
    },
    shebang: els.shebang.value,
    body: els.body.value,
  };
}

function updateTriggerSummary() {
  els.noteName.textContent = els.note.value !== '' ? noteName(Number(els.note.value)) : '';
  const picksInput = velocityIsInput(readEditorCommand());
  els.velocity.placeholder = picksInput ? 'Input' : 'Any';
  els.velocity.disabled = els.channel.value.trim() === '' || picksInput;
  if (els.velocity.disabled) {
    els.velocity.value = '';
  }

  const trigger = readEditorTrigger();
  if (!trigger) {
    els.summary.textContent = 'Not bound to MIDI yet. That\'s fine: save it now and click Learn on it later.';
    return;
  }
  const problem = validateTrigger(trigger);
  if (problem) {
    els.summary.textContent = problem;
    return;
  }
  els.summary.replaceChildren('Runs on ', describeTrigger(trigger), '.', picksInput ? ' The velocity picks the input.' : '');
  const base = formatTrigger(trigger);
  const clash = state.scripts.find(s => s.base === base && s.file !== editing?.originalFile);
  if (clash) {
    els.summary.append(' ', h('strong', {}, `“${displayName(clash)}” already uses this trigger.`));
  }
}

function startEditorLearning() {
  if (learning?.target === 'editor') {
    stopLearning();
    return;
  }
  stopLearning();
  learning = { target: 'editor' };
  els.learn.classList.add('listening');
  els.learn.textContent = 'Listening… (click to cancel)';
  els.learnStatus.textContent = state.midi.inputs.length
    ? 'Press the key or pad you want to use.'
    : 'No MIDI inputs found yet. Plug one in, then press a pad.';
}

function offerExactVelocity(velocity) {
  els.learnStatus.append(h('button', {
    type: 'button',
    class: 'link',
    onclick: event => {
      els.velocity.value = velocity;
      updateTriggerSummary();
      event.target.remove();
    },
  }, `Only at velocity ${velocity}`));
}

async function saveEditor() {
  els.formError.hidden = true;
  const trigger = readEditorTrigger();
  const problem = trigger && validateTrigger(trigger);
  if (problem) {
    return showFormError(problem);
  }
  els.save.disabled = true;
  try {
    const saved = await api('POST', '/api/scripts', {
      originalFile: editing.originalFile || undefined,
      trigger,
      ...readEditorCommand(),
    });
    editing = null;
    stopLearning();
    els.editor.close();
    toast(`Saved ${displayName(saved)}`);
    await load();
  }
  catch (e) {
    showFormError(e.message);
  }
  finally {
    els.save.disabled = false;
  }
}

async function deleteFromEditor() {
  const file = editing.originalFile;
  const script = state.scripts.find(s => s.file === file);
  if (!confirm(`Move “${script ? displayName(script) : file}” to the .trash folder inside your scripts folder? It will stop running.`)) {
    return;
  }
  try {
    const result = await api('DELETE', `/api/scripts/${encodeURIComponent(file)}`, {});
    editing = null;
    els.editor.close();
    toast(`Moved to ${result.trashedTo}`);
    await load();
  }
  catch (e) {
    showFormError(e.message);
  }
}

/**
 * There's no MIDI note in a test run, so ask for the velocity if the command uses it. Returns null if cancelled.
 */
function askTestVelocity(usesVelocity, picksInput, trigger) {
  if (!usesVelocity || (trigger && trigger.velocity !== null)) {
    return {};
  }
  const answer = prompt(picksInput ? 'Which input? (Sent as the note\'s velocity.)' : 'Which velocity should the test use?', testVelocity);
  if (answer === null) {
    return null;
  }
  const velocity = Number(answer);
  if (!answer.trim() || !Number.isInteger(velocity) || velocity < 1 || velocity > 127) {
    toast('Velocity must be a whole number from 1 to 127.');
    return null;
  }
  testVelocity = velocity;
  return { velocity };
}

async function testRunDraft() {
  if (!editing?.editable) {
    return;
  }
  const draft = readEditorCommand();
  const trigger = readEditorTrigger();
  const test = askTestVelocity(draftUsesVelocity(), velocityIsInput(draft), trigger);
  if (!test) {
    return;
  }
  showRunning();
  try {
    showRunResult(await api('POST', '/api/run', { draft, trigger, ...test }));
  }
  catch (e) {
    showRunResult({ ok: false, stderr: e.message, stdout: '', code: null });
  }
}

async function runSaved(script) {
  const test = askTestVelocity(script.usesVelocity, velocityIsInput(script), script.trigger);
  if (!test) {
    return;
  }
  try {
    const result = await api('POST', '/api/run', { file: script.file, ...test });
    if (result.ok) {
      const output = result.stdout.trim().replace(/\s+/g, ' ');
      toast(`Ran ${displayName(script)}${output ? `: ${output.slice(0, 80)}` : ''}`);
    }
    else {
      openEditor(script);
      showRunResult(result);
    }
  }
  catch (e) {
    toast(e.message);
  }
}

function showRunning() {
  els.runOutput.hidden = false;
  els.runStatus.className = 'run-status';
  els.runStatus.textContent = 'Running…';
  els.runText.replaceChildren();
}

function showRunResult(result) {
  els.runOutput.hidden = false;
  els.runStatus.className = `run-status ${result.ok ? 'ok' : 'bad'}`;
  if (result.ok) {
    els.runStatus.textContent = `Finished OK in ${result.durationMs} ms`;
  }
  else if (result.timedOut) {
    els.runStatus.textContent = 'Stopped after 30 seconds';
  }
  else {
    els.runStatus.textContent = `Failed${result.code !== null && result.code !== undefined ? ` with exit code ${result.code}` : ''}`;
  }
  const parts = [];
  if (result.stdout) {
    parts.push(h('span', {}, result.stdout));
  }
  if (result.stderr) {
    parts.push(h('span', { class: 'stderr' }, result.stderr));
  }
  if (!parts.length) {
    parts.push(h('span', { class: 'none' }, '(no output)'));
  }
  els.runText.replaceChildren(...parts);
  els.runOutput.scrollIntoView({ block: 'nearest' });
}

function showFormError(message) {
  els.formError.textContent = message;
  els.formError.hidden = false;
}

async function makeExecutable(file) {
  try {
    await api('POST', `/api/scripts/${encodeURIComponent(file)}/make-executable`, {});
    await load();
  }
  catch (e) {
    toast(e.message);
  }
}

/* ---------- Settings ---------- */

function openAtemSettings() {
  openSettings();
  els.atemAddress.focus();
}

function openSettings() {
  els.atemAddress.value = state.settings.atemAddress || '';
  els.atemAddressHint.textContent = 'The switcher\'s IP address, shared by every ATEM command. Only M/E 1 is controlled.';
  els.slackUrl.value = state.settings.slackWebhookUrl || '';
  els.slackUrlHint.textContent = `Every Slack command posts here. Saved in ${state.dir}/.midi-shell-commands.env, readable only by you.`;
  els.learnVelocity.checked = localStorage.getItem('msc-learn-velocity') === 'true';
  els.settingsError.hidden = true;
  els.settings.showModal();
  els.slackUrl.focus();
}

async function checkAtem() {
  els.atemCheck.disabled = true;
  els.atemAddressHint.textContent = 'Connecting…';
  try {
    const { name, inputs } = await api('POST', '/api/atem/check', { address: els.atemAddress.value });
    // The ones a velocity can reach.
    const cameras = inputs.filter(i => i.onMe1 && i.id >= 1 && i.id <= 127);
    els.atemAddressHint.textContent = `Connected to ${name}. Inputs: ${cameras.map(i => `${i.id} ${i.name}`.trim()).join(', ')}.`;
  }
  catch (e) {
    els.atemAddressHint.textContent = e.message;
  }
  finally {
    els.atemCheck.disabled = false;
  }
}

async function saveSettings(event) {
  event.preventDefault();
  els.settingsError.hidden = true;
  try {
    state.settings = await api('POST', '/api/settings', {
      slackWebhookUrl: els.slackUrl.value,
      atemAddress: els.atemAddress.value,
    });
    localStorage.setItem('msc-learn-velocity', String(els.learnVelocity.checked));
    els.settings.close();
    toast('Settings saved');
    render();
    if (els.editor.open) {
      renderSlackHint();
      renderAtemFields();
    }
  }
  catch (e) {
    els.settingsError.textContent = e.message;
    els.settingsError.hidden = false;
  }
}

/* ---------- Misc ---------- */

let toastTimer;
function toast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (els.toast.hidden = true), 3500);
}

/* ---------- Wiring ---------- */

for (const template of TEMPLATES) {
  els.template.append(h('option', { value: template.label }, template.label));
}

for (const [action, { label }] of Object.entries(ATEM_ACTIONS)) {
  els.quickAtem.append(h('option', { value: action }, label));
  els.atemAction.append(h('option', { value: action }, label));
}

els.template.addEventListener('change', () => {
  const template = TEMPLATES.find(t => t.label === els.template.value);
  els.template.value = '';
  if (!template) {
    return;
  }
  const current = els.body.value.trim();
  const isTemplate = TEMPLATES.some(t => t.body === current);
  els.body.value = !current || isTemplate ? template.body : `${els.body.value.replace(/\s+$/, '')}\n${template.body}`;
  els.body.focus();
});

els.quickAdd.addEventListener('submit', quickAdd);
els.quickAdd.addEventListener('change', event => {
  if (event.target.name === 'quick-kind') {
    renderQuickHint();
    (quickKind() === 'atem' ? els.quickAtem : els.quickValue).focus();
  }
  else if (event.target === els.quickAtem) {
    renderQuickHint();
  }
});

els.sort.value = localStorage.getItem('msc-sort') || 'trigger';
els.sort.addEventListener('change', () => {
  localStorage.setItem('msc-sort', els.sort.value);
  renderList();
});
els.search.addEventListener('input', renderList);
$('new-command').addEventListener('click', () => openEditor(null));
$('clear-feed').addEventListener('click', () => {
  els.feed.replaceChildren();
  feedCount = 0;
  els.feedEmpty.hidden = false;
});
els.folder.addEventListener('click', () => api('POST', '/api/reveal', {}).catch(e => toast(e.message)));

els.form.addEventListener('change', event => {
  if (event.target.name === 'f-kind') {
    setEditorKind(event.target.value);
  }
});
els.atemAction.addEventListener('change', () => {
  renderAtemFields();
  updateTriggerSummary();
});
els.atemInput.addEventListener('input', updateTriggerSummary);
els.learn.addEventListener('click', startEditorLearning);
for (const el of [els.type, els.note, els.channel, els.velocity]) {
  el.addEventListener('input', updateTriggerSummary);
}
els.form.addEventListener('submit', event => {
  event.preventDefault();
  saveEditor();
});
$('editor-close').addEventListener('click', closeEditor);
els.editor.addEventListener('cancel', event => {
  event.preventDefault();
  if (learning) {
    stopLearning();
  }
  else {
    closeEditor();
  }
});
els.deleteButton.addEventListener('click', deleteFromEditor);
els.testRun.addEventListener('click', testRunDraft);
els.editor.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key === 's') {
    event.preventDefault();
    saveEditor();
  }
  else if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault();
    testRunDraft();
  }
});

$('open-settings').addEventListener('click', openSettings);
els.settingsForm.addEventListener('submit', saveSettings);
els.atemCheck.addEventListener('click', checkAtem);
$('settings-close').addEventListener('click', () => els.settings.close());
$('settings-cancel').addEventListener('click', () => els.settings.close());

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && learning?.target === 'card') {
    stopLearning();
  }
  else if (event.key === '/' && !els.editor.open && !els.settings.open && !event.target.matches('input, textarea, select')) {
    event.preventDefault();
    els.search.focus();
  }
});

const events = new EventSource('/api/events');
events.addEventListener('scripts', loadSoon);
events.addEventListener('midi', event => onMidi(JSON.parse(event.data)));
events.addEventListener('inputs', event => {
  state.midi.inputs = JSON.parse(event.data).inputs;
  renderInputs();
});
events.addEventListener('open', loadSoon);

setInterval(load, 15000);
renderQuickHint();
load();
