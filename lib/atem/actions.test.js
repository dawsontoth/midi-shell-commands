import { describe, expect, it } from 'vitest';
import { describeAtem, formatAtem, normalizeAtem, parseAtem, validateAtem } from './actions.js';

describe('ATEM actions', () => {
  it('round-trips through the @atem comment', () => {
    for (const text of ['program velocity', 'preview 3', 'cut', 'auto']) {
      expect(formatAtem(parseAtem(text))).toBe(text);
    }
  });

  it('takes the input from the velocity unless one is given', () => {
    expect(parseAtem('program')).toEqual({ action: 'program', input: 'velocity' });
    expect(normalizeAtem({ action: 'preview', input: ' ' })).toEqual({ action: 'preview', input: 'velocity' });
    expect(normalizeAtem({ action: 'cut', input: '4' })).toEqual({ action: 'cut', input: '' });
  });

  it('validates', () => {
    expect(validateAtem(parseAtem('program velocity'))).toBeNull();
    expect(validateAtem(parseAtem('program 3010'))).toBeNull();
    expect(validateAtem(parseAtem('cut'))).toBeNull();
    expect(validateAtem(parseAtem(''))).toMatch(/Pick what/);
    expect(validateAtem(parseAtem('toString'))).toMatch(/Pick what/);
    for (const input of ['-1', '1.5', '70000', '$(say hi)', '1;ls']) {
      expect(validateAtem({ action: 'program', input }), input).toMatch(/whole number/);
    }
  });

  it('describes', () => {
    expect(describeAtem(parseAtem('program'))).toBe('Set program input from velocity');
    expect(describeAtem(parseAtem('preview 3'))).toBe('Set preview input to 3');
    expect(describeAtem(parseAtem('auto'))).toBe('Auto transition');
  });
});
