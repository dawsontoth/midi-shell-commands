import { describe, expect, it } from 'vitest';
import { baseNameOf, extensionOf, formatTrigger, noteName, parseTrigger, validateTrigger } from './triggers.js';

describe('triggers', () => {
  it('parses every pattern the daemon matches', () => {
    expect(parseTrigger('noteon.10.13.37')).toEqual({ type: 'noteon', note: 10, channel: 13, velocity: 37 });
    expect(parseTrigger('noteoff.72.0')).toEqual({ type: 'noteoff', note: 72, channel: 0, velocity: null });
    expect(parseTrigger('noteon.72')).toEqual({ type: 'noteon', note: 72, channel: null, velocity: null });
  });

  it('rejects names the daemon would never match', () => {
    expect(parseTrigger('noteon')).toBeNull();
    expect(parseTrigger('README')).toBeNull();
    expect(parseTrigger('noteon.072')).toBeNull();
    expect(parseTrigger('cc.7.0')).toBeNull();
    expect(parseTrigger('noteon.1.2.3.4')).toBeNull();
  });

  it('round-trips through formatTrigger', () => {
    for (const base of ['noteon.0.13.37', 'noteoff.127.15', 'noteon.60']) {
      expect(formatTrigger(parseTrigger(base))).toBe(base);
    }
  });

  it('computes base names and extensions like the daemon', () => {
    expect(baseNameOf('noteon.0.13.37.sh')).toBe('noteon.0.13.37');
    expect(baseNameOf('noteon.72')).toBe('noteon');
    expect(extensionOf('noteon.72.sh')).toBe('.sh');
    expect(extensionOf('noext')).toBe('');
  });

  it('explains out-of-range triggers', () => {
    expect(validateTrigger({ type: 'noteon', note: 10, channel: 13, velocity: 37 })).toBeNull();
    expect(validateTrigger({ type: 'noteon', note: 128, channel: null, velocity: null })).toMatch(/Note/);
    expect(validateTrigger({ type: 'noteon', note: 1, channel: 16, velocity: null })).toMatch(/Channel/);
    expect(validateTrigger({ type: 'noteon', note: 1, channel: null, velocity: 5 })).toMatch(/channel/);
    expect(validateTrigger({ type: 'cc', note: 1 })).toMatch(/Type/);
  });

  it('names notes with middle C as C4', () => {
    expect(noteName(60)).toBe('C4');
    expect(noteName(0)).toBe('C-1');
    expect(noteName(10)).toBe('A#-1');
    expect(noteName(128)).toBe('');
  });
});
