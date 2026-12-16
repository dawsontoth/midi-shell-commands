// Messages worth showing in the activity feed. Clock, active sensing and the like arrive many times a second.
const SHOWN_TYPES = new Set(['noteon', 'noteoff', 'cc', 'program', 'pitch', 'poly aftertouch', 'channel aftertouch']);

/**
 * Listens to every MIDI input (picking up new ones as they appear) so the GUI can show activity
 * and "learn" triggers. It never runs scripts; the background service does that.
 */
export function createMidiMonitor({ easymidi, onMessage, onInputsChanged, pollMs = 5000 }) {
  const inputs = new Map();
  let timer;

  function refresh() {
    let names;
    try {
      names = easymidi.getInputs();
    }
    catch {
      names = [];
    }
    let changed = false;
    for (const name of names) {
      if (inputs.has(name)) {
        continue;
      }
      try {
        const input = new easymidi.Input(name);
        input.on('message', msg => {
          if (SHOWN_TYPES.has(msg._type)) {
            onMessage({ ...msg, input: name });
          }
        });
        inputs.set(name, input);
        changed = true;
      }
      catch {
        // The device vanished between listing and opening; try again next time.
      }
    }
    for (const [name, input] of inputs) {
      if (!names.includes(name)) {
        closeQuietly(input);
        inputs.delete(name);
        changed = true;
      }
    }
    if (changed) {
      onInputsChanged?.(list());
    }
  }

  function list() {
    return [...inputs.keys()];
  }

  return {
    start() {
      refresh();
      timer = setInterval(refresh, pollMs);
      timer.unref?.();
    },
    stop() {
      clearInterval(timer);
      for (const input of inputs.values()) {
        closeQuietly(input);
      }
      inputs.clear();
    },
    inputs: list,
  };
}

function closeQuietly(input) {
  try {
    input.close();
  }
  catch {
    // Already closed.
  }
}
