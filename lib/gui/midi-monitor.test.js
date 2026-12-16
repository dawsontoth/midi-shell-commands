import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createMidiMonitor } from './midi-monitor.js';

function fakeEasymidi(names) {
  const opened = {};
  class Input extends EventEmitter {
    constructor(name) {
      super();
      this.closed = false;
      opened[name] = this;
    }
    close() {
      this.closed = true;
    }
  }
  return { getInputs: () => names, Input, opened };
}

describe('MIDI monitor', () => {
  it('opens inputs, forwards useful messages, and drops unplugged devices', () => {
    vi.useFakeTimers();
    const names = ['Pad'];
    const easymidi = fakeEasymidi(names);
    const onMessage = vi.fn();
    const onInputsChanged = vi.fn();
    const monitor = createMidiMonitor({ easymidi, onMessage, onInputsChanged, pollMs: 1000 });

    monitor.start();
    expect(monitor.inputs()).toEqual(['Pad']);
    expect(onInputsChanged).toHaveBeenLastCalledWith(['Pad']);

    easymidi.opened.Pad.emit('message', { _type: 'noteon', note: 1, channel: 0, velocity: 9 });
    easymidi.opened.Pad.emit('message', { _type: 'clock' });
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onMessage).toHaveBeenCalledWith({ _type: 'noteon', note: 1, channel: 0, velocity: 9, input: 'Pad' });

    names.splice(0, 1, 'Keys');
    vi.advanceTimersByTime(1000);
    expect(easymidi.opened.Pad.closed).toBe(true);
    expect(monitor.inputs()).toEqual(['Keys']);

    monitor.stop();
    expect(easymidi.opened.Keys.closed).toBe(true);
    vi.useRealTimers();
  });
});
