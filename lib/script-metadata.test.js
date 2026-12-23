import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { commentPrefixFor, composeScript, parseScript, readScriptInfo } from './script-metadata.js';

describe('script metadata', () => {
  it('reads the name and description out of the header', () => {
    const parsed = parseScript('#!/bin/bash\n# @name Start recording\n# @description HyperDeck\necho "record" | nc 10.1.32.129 9993\n');
    expect(parsed).toEqual({
      shebang: '#!/bin/bash',
      name: 'Start recording',
      description: 'HyperDeck',
      kind: '',
      text: '',
      url: '',
      atem: '',
      body: 'echo "record" | nc 10.1.32.129 9993',
    });
  });

  it('handles scripts without a shebang or metadata', () => {
    expect(parseScript('say 72')).toEqual({ shebang: '', name: '', description: '', kind: '', text: '', url: '', atem: '', body: 'say 72' });
  });

  it('keeps other comments and ignores @name lines after the header', () => {
    const parsed = parseScript('#!/bin/sh\n# keep me\n// @name Hi\necho one\n# @name not metadata\n');
    expect(parsed.name).toBe('Hi');
    expect(parsed.body).toBe('# keep me\necho one\n# @name not metadata');
  });

  it('round-trips through composeScript', () => {
    const parts = { shebang: '#!/bin/bash', name: 'Slack: communion', description: 'Posts to #general', kind: '', text: '', url: '', atem: '', body: 'curl -X POST https://hooks.slack.com/services' };
    const content = composeScript(parts);
    expect(content).toBe('#!/bin/bash\n# @name Slack: communion\n# @description Posts to #general\ncurl -X POST https://hooks.slack.com/services\n');
    expect(parseScript(content)).toEqual(parts);
  });

  it('keeps multi-line message text on one comment line', () => {
    const parts = { shebang: '#!/bin/bash', name: 'Note', description: '', kind: 'slack', text: 'Line "one"\nLine two', url: '', atem: '', body: 'curl' };
    const content = composeScript(parts);
    expect(content).toContain('# @kind slack\n# @text "Line \\"one\\"\\nLine two"\n');
    expect(parseScript(content)).toEqual(parts);
  });

  it('uses // comments for JavaScript', () => {
    expect(commentPrefixFor('noteon.1.js', '')).toBe('//');
    expect(commentPrefixFor('noteon.1', '#!/usr/bin/env node')).toBe('//');
    expect(commentPrefixFor('noteon.1.py', '#!/usr/bin/env python3')).toBe('#');
    expect(composeScript({ shebang: '#!/usr/bin/env node', name: 'X', body: 'console.log(1)', fileName: 'a.js' }))
      .toBe('#!/usr/bin/env node\n// @name X\nconsole.log(1)\n');
  });

  it('collapses names onto one line', () => {
    expect(composeScript({ name: 'a\nb', body: 'x' })).toBe('# @name a b\nx\n');
  });

  it('keeps an ATEM action in a comment', () => {
    const parts = { shebang: '#!/bin/bash', name: 'Camera', description: '', kind: 'atem', text: '', url: '', atem: 'program velocity', body: 'x' };
    const content = composeScript(parts);
    expect(content).toBe('#!/bin/bash\n# @name Camera\n# @kind atem\n# @atem program velocity\nx\n');
    expect(parseScript(content)).toEqual(parts);
  });

  it('reads what the daemon needs from a file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msc-meta-'));
    const file = path.join(dir, 'noteon.1.sh');
    fs.writeFileSync(file, '#!/bin/bash\n# @name Lights on\necho\n');
    expect(readScriptInfo(file)).toEqual({ name: 'Lights on', kind: '', usesVelocity: false });
    fs.writeFileSync(file, '# @kind atem\necho "$MIDI_VELOCITY"\n');
    expect(readScriptInfo(file)).toEqual({ name: '', kind: 'atem', usesVelocity: true });
    expect(readScriptInfo(path.join(dir, 'missing.sh'))).toEqual({ name: '', kind: '', usesVelocity: false });
    fs.rmSync(dir, { recursive: true });
  });
});
