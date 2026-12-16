import { describe, expect, it } from 'vitest';
import { buildPlist, guiServiceDisabled, launchPathFor } from './launch-agent.js';

describe('launch agents', () => {
  it('builds a plist that keeps the program running', () => {
    const plist = buildPlist({
      label: 'com.midi-shell-commands.gui',
      programArguments: ['/opt/homebrew/bin/midi-shell-commands-gui', '/Users/me/Documents/Mine & Yours', '--service'],
      stdoutPath: '/Users/me/Library/Logs/gui.stdout.log',
      stderrPath: '/Users/me/Library/Logs/gui.stderr.log',
      launchPath: '/opt/homebrew/bin:/usr/bin',
    });
    expect(plist).toContain('<string>com.midi-shell-commands.gui</string>');
    expect(plist).toContain('      <string>/Users/me/Documents/Mine &amp; Yours</string>\n      <string>--service</string>\n    </array>');
    expect(plist).toContain('<key>KeepAlive</key>\n    <true/>');
    expect(plist).toContain('<string>/opt/homebrew/bin:/usr/bin</string>');
  });

  it('puts Homebrew first and the installing node last, without repeats', () => {
    expect(launchPathFor('/opt/homebrew/bin/node')).toBe('/opt/homebrew/bin:/usr/local/bin:/usr/local/sbin:/usr/bin:/bin:/usr/sbin:/sbin');
    expect(launchPathFor('/Users/me/.nvm/versions/node/v26.15.0/bin/node').split(':').at(-1)).toBe('/Users/me/.nvm/versions/node/v26.15.0/bin');
  });

  it('lets the always-on GUI be turned off', () => {
    expect(guiServiceDisabled({})).toBe(false);
    expect(guiServiceDisabled({ MIDI_SHELL_COMMANDS_GUI: 'on' })).toBe(false);
    for (const value of ['off', 'OFF', '0', 'false', 'no']) {
      expect(guiServiceDisabled({ MIDI_SHELL_COMMANDS_GUI: value })).toBe(true);
    }
  });
});
