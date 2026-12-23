import { describe, expect, it } from 'vitest';
import { isIgnoredRelease } from './is-ignored-release.js';

const cut = { kind: 'atem', usesVelocity: false };
const program = { kind: 'atem', usesVelocity: true };
const press = { _type: 'noteon', velocity: 3 };
const release = { _type: 'noteon', velocity: 0 };
const noteOff = { _type: 'noteoff', velocity: 0 };

describe('isIgnoredRelease', () => {
  it('keeps ATEM commands from running again on release', () => {
    expect(isIgnoredRelease(press, cut, false)).toBe(false);
    expect(isIgnoredRelease(press, program, false)).toBe(false);
    expect(isIgnoredRelease(release, cut, false)).toBe(true);
    expect(isIgnoredRelease(release, program, false)).toBe(true);
    expect(isIgnoredRelease(noteOff, program, false)).toBe(true);
  });

  it('respects a command bound to note off or to velocity 0', () => {
    expect(isIgnoredRelease(noteOff, cut, false)).toBe(false);
    expect(isIgnoredRelease(release, cut, true)).toBe(false);
  });

  it('leaves other commands as they were', () => {
    expect(isIgnoredRelease(release, { kind: '', usesVelocity: true }, false)).toBe(false);
  });
});
