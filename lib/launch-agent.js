import path from 'node:path';

export const SERVICE_LABEL = 'com.midi-shell-commands';
export const GUI_LABEL = 'com.midi-shell-commands.gui';

/**
 * launchd starts agents with a minimal PATH. Include Homebrew's bin (Apple Silicon) and, last, the directory of
 * the node running this install (e.g. nvm), so the "#!/usr/bin/env node" shebang can find node.
 */
export function launchPathFor(nodePath = process.execPath) {
  const dirs = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/local/sbin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
    path.dirname(nodePath),
  ];
  return [...new Set(dirs)].join(':');
}

/**
 * A LaunchAgent that starts at login and is restarted whenever it stops.
 */
export function buildPlist({ label, programArguments, stdoutPath, stderrPath, launchPath }) {
  const args = programArguments.map(arg => `      <string>${escapeXml(arg)}</string>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>${escapeXml(label)}</string>
    <key>ProgramArguments</key>
    <array>
${args}
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>${escapeXml(stdoutPath)}</string>
    <key>StandardErrorPath</key>
    <string>${escapeXml(stderrPath)}</string>
    <key>EnvironmentVariables</key>
    <dict>
      <key>PATH</key>
      <string>${escapeXml(launchPath)}</string>
    </dict>
  </dict>
</plist>`;
}

/**
 * Whether the always-on GUI was turned off for this install, e.g. MIDI_SHELL_COMMANDS_GUI=off npm install -g ….
 */
export function guiServiceDisabled(env = process.env) {
  return /^(off|0|false|no)$/i.test(String(env.MIDI_SHELL_COMMANDS_GUI ?? '').trim());
}

function escapeXml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
