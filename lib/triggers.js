export const TRIGGER_TYPES = ['noteon', 'noteoff'];

const TRIGGER_PATTERN = /^(noteon|noteoff)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?)?$/;
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/**
 * The name the daemon matches against: everything before the last dot.
 * Mirrors lib/refresh-scripts.js exactly, so "noteon.72" (no extension) has the base "noteon".
 */
export function baseNameOf(fileName) {
  return fileName.split('.').slice(0, -1).join('.');
}

export function extensionOf(fileName) {
  const i = fileName.lastIndexOf('.');
  return i > 0 ? fileName.slice(i) : '';
}

/**
 * Parses a base name like "noteon.10.13.37" into its parts.
 * Returns null when the name is not a trigger the daemon would ever match.
 */
export function parseTrigger(baseName) {
  const match = TRIGGER_PATTERN.exec(baseName);
  if (!match) {
    return null;
  }
  const [, type, note, channel, velocity] = match;
  return {
    type,
    note: Number(note),
    channel: channel === undefined ? null : Number(channel),
    velocity: velocity === undefined ? null : Number(velocity),
  };
}

export function formatTrigger({ type, note, channel, velocity }) {
  const parts = [type, note];
  if (channel !== null && channel !== undefined) {
    parts.push(channel);
    if (velocity !== null && velocity !== undefined) {
      parts.push(velocity);
    }
  }
  return parts.join('.');
}

/**
 * Returns a human-readable problem with the trigger, or null if it can fire.
 */
export function validateTrigger(trigger) {
  if (!trigger || !TRIGGER_TYPES.includes(trigger.type)) {
    return 'Type must be Note On or Note Off.';
  }
  if (!isIntInRange(trigger.note, 0, 127)) {
    return 'Note must be a whole number from 0 to 127.';
  }
  const hasChannel = trigger.channel !== null && trigger.channel !== undefined;
  const hasVelocity = trigger.velocity !== null && trigger.velocity !== undefined;
  if (hasChannel && !isIntInRange(trigger.channel, 0, 15)) {
    return 'Channel must be a whole number from 0 to 15.';
  }
  if (hasVelocity && !hasChannel) {
    return 'To match a velocity, also pick a channel.';
  }
  if (hasVelocity && !isIntInRange(trigger.velocity, 0, 127)) {
    return 'Velocity must be a whole number from 0 to 127.';
  }
  return null;
}

/**
 * MIDI note number to a name, using the common convention where 60 is C4.
 */
export function noteName(note) {
  if (!isIntInRange(note, 0, 127)) {
    return '';
  }
  return `${NOTE_NAMES[note % 12]}${Math.floor(note / 12) - 1}`;
}

function isIntInRange(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}
