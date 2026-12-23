# MIDI Shell Commands

Execute shell scripts when MIDI events occur.

This tool listens to all available MIDI inputs on your system and, when a MIDI note event is received, it looks for an executable file in
your scripts directory whose name matches the event. If a match is found, it runs that script.

## How it works

- On startup, the app scans the directory you provide for scripts (non-hidden files) and remembers the names without their extensions.
- It listens to MIDI inputs using the `easymidi` library.
- For each incoming note event (`noteon` or `noteoff`), it tries these filename patterns, from most specific to least specific:
  - `{_type}.{note}.{channel}.{velocity}`
  - `{_type}.{note}.{channel}`
  - `{_type}.{note}`

Where:

- `_type` is `noteon` or `noteoff`.
- `note` is a MIDI note number (0–127).
- `channel` is the MIDI channel (0–15).
- `velocity` is the event velocity (0–127).

If the base name of a script (filename without its extension) exactly matches one of those patterns, that script will be executed.

Examples based on the included sample scripts:

- `noteon.72.sh` will execute on any Note On for note 72, any channel, any velocity.
- `noteon.72.0.127.sh` will execute only for Note On of note 72 on channel 0 with velocity 127.

The application periodically checks for new MIDI input devices and will start listening to them automatically.

## Requirements

- Node.js 14+ (any modern LTS should work)
- A system with MIDI inputs accessible to Node (virtual or physical)

## Installation

1. Clone this repository.
2. Install dependencies:

   npm install

3. Ensure your scripts are executable (Unix/macOS):

   chmod +x ./scripts/*.sh

On macOS, a LaunchAgent will be installed on npm install that automatically runs this tool in the background watching
`~/Documents/MidiShellCommands` at login, plus one that keeps the GUI available. See Daemon mode and GUI below.

## Usage

You can run the tool in a few ways:

- After a global install (recommended):

  midi-shell-commands ./scripts

- Using npx without installing globally:

  npx midi-shell-commands ./scripts

- Using the provided npm script (watches the `./scripts` directory):

  npm start

- Or directly with Node, specifying the path to your scripts directory:

  node midi-shell-commands.js ./scripts

Replace `./scripts` with the path to your own directory containing executable scripts.

On launch, you should see console output when a matching script is executed, for example:

Executing noteon.72.sh

## GUI

A small web app for managing your commands. To open it:

```
midi-shell-commands-gui
```

It opens in your browser and edits the folder the background service watches (or `~/Documents/MidiShellCommands`). Pass a
folder to edit a different one: `midi-shell-commands-gui ./scripts`. From a clone, `npm run gui` opens `./scripts`.

On macOS the install also runs the GUI in the background (LaunchAgent `com.midi-shell-commands.gui`), so it's always at
http://127.0.0.1:7313. Open it once with `midi-shell-commands-gui`; after that, that browser can just go to (or
bookmark) http://127.0.0.1:7313. To skip the always-on GUI, install with `MIDI_SHELL_COMMANDS_GUI=off`.

- **Add commands quickly.** Pick Terminal, Slack message, Web request or ATEM switcher, type the command, message or URL
  (or choose the ATEM action), and press Enter. New commands start out unbound (saved as `unbound.<name>.sh`, which MIDI never runs), so you can add a batch first.
- **Learn.** Click Learn on any command and press a key or pad; the command is bound to it. Or type the note, channel and
  velocity right on the command.
- **Slack messages** only need the text. Every Slack command posts to one webhook URL, set under Settings and saved in
  `.midi-shell-commands.env` in your scripts folder (readable only by you).
- **ATEM switcher** commands control M/E 1 of a Blackmagic ATEM. See below.
- **Live MIDI** shows everything your controllers send and which commands each press runs, with a Create link for
  presses that don't run anything yet.
- **Run / Test run** runs a command the same way the background service does and shows its output.
- Deleted commands go to a `.trash` folder inside your scripts folder.

Options: `--port <port>` (default 7313), `--no-open`, `--no-midi`, `--service` (run without opening a browser, as the
background GUI does). The GUI only listens on 127.0.0.1, and only browsers that opened its link can use it: the link's
key is saved in `~/Library/Application Support/midi-shell-commands/gui-token`, readable only by you.

Commands made in the GUI are ordinary scripts with a few comments at the top, so you can still edit them by hand:

```
#!/bin/bash
# @name Start recording
# @description Tells the HyperDeck to start recording
echo "record" | nc 10.1.32.129 9993
```

`@name` also shows up in the background service's log: `Executing noteon.0.13.37.sh (Start recording)`.

## ATEM switchers

Enter the switcher's IP address under Settings (Check connects and lists its inputs, without changing anything), then add
an ATEM switcher command:

| Action            | What it does on M/E 1                                                 |
|-------------------|-----------------------------------------------------------------------|
| Set program input | Puts an input on program. The input is the note's velocity, or fixed. |
| Set preview input | Puts an input on preview. The input is the note's velocity, or fixed. |
| Cut               | Cuts between preview and program.                                     |
| Auto transition   | Runs the current transition.                                          |

With the input left blank, one channel and note covers every camera: velocity 1 is input 1, velocity 2 is input 2, and so on.

- Velocity 0 is ignored, because many controllers send it when a key is released.
- ATEM commands run one at a time in the order their notes arrive, so "set preview" and "cut" can be sent back to back.
- An input the switcher doesn't have is reported as an error instead of being ignored.

Scripts can use the same command directly, and `info` shows the inputs and what's on program and preview:

```
midi-shell-commands-atem 192.168.10.240 info
midi-shell-commands-atem 192.168.10.240 program 3
midi-shell-commands-atem 192.168.10.240 cut
```

## Writing scripts

- Place your executable files in the directory you pass to the app.
- Name your scripts according to one of the supported patterns. The extension can be anything; the match is done on the filename without the
  extension.
- Scripts are executed with the working directory set to the scripts directory, so relative paths within your script are relative to that
  directory.
- You can write scripts in any language available on your system (sh, bash, Python, etc.). Ensure the shebang is present and the file is
  executable.

- Scripts can read the note that ran them from `$MIDI_EVENT` (`noteon` or `noteoff`), `$MIDI_NOTE`, `$MIDI_CHANNEL` and
  `$MIDI_VELOCITY`. For example, `noteon.60.1.sh` can use the velocity as a value from 0 to 127.
- A script runs at most once a second, so the same note from two MIDI inputs doesn't run it twice. If it uses
  `$MIDI_VELOCITY`, a different velocity always runs it.

Example Bash script (saved as `scripts/noteon.60.sh`):

```
#!/usr/bin/env bash
echo "Middle C was pressed!" >> ./midi-log.txt
```

Make it executable:

```
chmod +x scripts/noteon.60.sh
```

## Daemon mode (macOS)

- On macOS, when you run `npm install` for this package, it will:
  - Create the directory `~/Documents/MidiShellCommands` if it does not exist.
  - Install a LaunchAgent at `~/Library/LaunchAgents/com.midi-shell-commands.plist` that starts `midi-shell-commands` at login, watching
    that directory.
  - Install a second LaunchAgent, `com.midi-shell-commands.gui.plist`, that keeps the GUI running at http://127.0.0.1:7313
    (skipped, and removed if present, when installed with `MIDI_SHELL_COMMANDS_GUI=off`).
  - Attempt to load the LaunchAgents immediately so they begin running right away.
- Logs can be found at `~/Library/Logs/midi-shell-commands.stdout.log` and `~/Library/Logs/midi-shell-commands.stderr.log`
  (the GUI's are `midi-shell-commands-gui.stdout.log` and `.stderr.log`).
- To manage the LaunchAgent manually:
  - Reload:
    `launchctl unload ~/Library/LaunchAgents/com.midi-shell-commands.plist && launchctl load -w ~/Library/LaunchAgents/com.midi-shell-commands.plist`
  - Disable autostart: `launchctl unload -w ~/Library/LaunchAgents/com.midi-shell-commands.plist`
  - Remove: delete the plist file and unload it.
- If you run `midi-shell-commands` with no arguments, it will also default to watching `~/Documents/MidiShellCommands`.

## Notes and behavior

- Only non-hidden files in the scripts directory are considered (files not starting with a dot).
- Matching is exact and case-sensitive on the base filename.
- Multiple scripts can exist; if multiple basenames match different events, each will run when its event occurs.
- If multiple files share the same basename with different extensions (e.g., `.sh`, `.py`), each event will run the one that matches by
  basename encountered in the initial directory scan order. Multiple scripts can get invoked by a single note.
- The app listens for `noteon` and `noteoff`. Other MIDI events are currently ignored.
- The process will close all MIDI inputs on exit.

## Troubleshooting

- "Please pass the path to the directory containing your scripts." — You must supply the scripts directory path as the last CLI argument (or
  use `npm start`).
- No scripts are executing:
  - Verify your file is executable (`chmod +x your-script`).
  - Double-check the filename exactly matches one of the patterns for the event you expect.
  - Confirm your MIDI device is connected and appears in your system. The app uses `easymidi.getInputs()` to enumerate inputs.
  - Add simple logging (e.g., `echo`) inside your script to verify execution.
- Permission denied when executing scripts: ensure the script has the executable bit set and that your user has permission to run it.

## Development

- Main entry: `midi-shell-commands.js`; GUI entry: `midi-shell-commands-gui.js` (code in `lib/gui`); ATEM command:
  `midi-shell-commands-atem.js` (code in `lib/atem`)
- Dependencies: `easymidi`
- Helpful npm scripts:
  - `npm start` — starts the watcher using `./scripts` as the scripts directory.
  - `npm run gui` — opens the GUI on `./scripts`.
  - `npm test` — runs the tests.

## License

ISC