#!/usr/local/bin/node
import childProcess from 'node:child_process';
/**
 * Postinstall script to set up macOS LaunchAgents: one runs midi-shell-commands on
 * ~/Documents/MidiShellCommands, the other keeps the GUI available at http://127.0.0.1:7313.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { escapePath } from './escape-path.js';
import { buildPlist, GUI_LABEL, guiServiceDisabled, launchPathFor, SERVICE_LABEL } from './launch-agent.js';
import { log } from './log.js';

const GUI_PORT = 7313;

(function main() {
  const platform = process.platform;
  if (platform !== 'darwin') {
    log('Postinstall daemon setup skipped (not macOS).');
    return;
  }

  const home = os.homedir();
  const scriptsDir = path.join(home, 'Documents', 'MidiShellCommands');
  try {
    fs.mkdirSync(scriptsDir, { recursive: true });
    // Add a sample README the first time, without overwriting user files.
    const readmePath = path.join(scriptsDir, 'README.txt');
    if (!fs.existsSync(readmePath)) {
      fs.writeFileSync(readmePath, 'Place executable scripts here. Names should match patterns like:\nnoteon.<note>\nnoteon.<note>.<channel>\nnoteon.<note>.<channel>.<velocity>\nMake files executable (chmod +x).');
    }
  }
  catch (e) {
    log(`Failed to create scripts directory at ${scriptsDir}: ${e.message}`);
    // Continue; LaunchAgent will still start and the app will create it on run.
  }

  const launchAgentsDir = path.join(home, 'Library', 'LaunchAgents');
  try {
    fs.mkdirSync(launchAgentsDir, { recursive: true });
  }
  catch (e) {
    log(`Failed to ensure LaunchAgents directory: ${e.message}`);
    return;
  }

  const launchPath = launchPathFor(process.execPath);
  const logsDir = path.join(home, 'Library', 'Logs');

  installAgent({
    label: SERVICE_LABEL,
    programArguments: [binPathFor('midi-shell-commands', 'midi-shell-commands.js'), scriptsDir],
    stdoutPath: path.join(logsDir, 'midi-shell-commands.stdout.log'),
    stderrPath: path.join(logsDir, 'midi-shell-commands.stderr.log'),
    launchPath,
  });

  if (guiServiceDisabled()) {
    removeAgent(GUI_LABEL);
    log('The always-on GUI is turned off (MIDI_SHELL_COMMANDS_GUI). Run midi-shell-commands-gui to open it when you need it.');
    return;
  }
  const guiInstalled = installAgent({
    label: GUI_LABEL,
    programArguments: [
      binPathFor('midi-shell-commands-gui', 'midi-shell-commands-gui.js'),
      scriptsDir,
      '--service',
      '--port',
      String(GUI_PORT),
    ],
    stdoutPath: path.join(logsDir, 'midi-shell-commands-gui.stdout.log'),
    stderrPath: path.join(logsDir, 'midi-shell-commands-gui.stderr.log'),
    launchPath,
  });
  if (guiInstalled) {
    log(`The GUI is always on at http://127.0.0.1:${GUI_PORT}. Run midi-shell-commands-gui to open it in your browser; after that, a bookmark of that address works.`);
  }

  function plistPathFor(label) {
    return path.join(launchAgentsDir, `${label}.plist`);
  }

  function installAgent({ label, ...options }) {
    const plistPath = plistPathFor(label);
    try {
      fs.writeFileSync(plistPath, buildPlist({ label, ...options }), { encoding: 'utf8' });
      log(`Installed LaunchAgent at ${plistPath}`);
    }
    catch (e) {
      log(`Failed to write LaunchAgent plist: ${e.message}`);
      return false;
    }
    loadAgent(plistPath);
    return true;
  }

  function removeAgent(label) {
    const plistPath = plistPathFor(label);
    if (!fs.existsSync(plistPath)) {
      return;
    }
    unloadAgent(plistPath);
    fs.rmSync(plistPath, { force: true });
    log(`Removed LaunchAgent at ${plistPath}`);
  }
})();

// Determine bin path where npm linked the CLI
function binPathFor(binName, fileName) {
  const npmPrefix = process.env.npm_config_prefix || '';
  if (npmPrefix) {
    // Typical global install
    const binPath = path.join(npmPrefix, 'bin', binName);
    if (fs.existsSync(binPath)) {
      return binPath;
    }
  }
  // Fallback to local project binary path
  return path.join(process.cwd(), fileName);
}

function unloadAgent(plistPath) {
  try {
    childProcess.execSync(`launchctl unload ${escapePath(plistPath)}`, { stdio: 'ignore' });
  }
  catch {
    // Not loaded; nothing to do.
  }
}

// Try to (re)load the LaunchAgent so it starts now
function loadAgent(plistPath) {
  try {
    if (process.env.SUDO_UID) {
      // Avoid trying to load as root for a user agent
      log('Skipping launchctl load because running under sudo. You can load it later with your user session.');
      return;
    }

    // Unload if already loaded to pick up updates
    unloadAgent(plistPath);

    // Preferred modern approach: bootstrap into the current user session
    const uid = process.getuid && process.getuid();
    if (uid) {
      try {
        childProcess.execSync(`launchctl bootstrap gui/${uid} ${escapePath(plistPath)}`, { stdio: 'ignore' });
        log('LaunchAgent bootstrapped.');
        return;
      }
      catch {
        console.log('Current user session bootstrap failed, falling back to legacy load.');
      }
    }

    // Fallback to legacy load
    childProcess.execSync(`launchctl load -w ${escapePath(plistPath)}`, { stdio: 'ignore' });
    log('LaunchAgent loaded.');
  }
  catch (e) {
    log(`Could not load LaunchAgent automatically: ${e.message}\nYou can load it manually with:\n  launchctl load -w ${plistPath}`);
  }
}
