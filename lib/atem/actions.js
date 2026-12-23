/*
 * What an ATEM command can do, all on M/E 1. Shared by the command line, the GUI's server and the browser.
 */

export const ATEM_ACTIONS = {
  program: { label: 'Set program input', name: 'Program input', takesInput: true },
  preview: { label: 'Set preview input', name: 'Preview input', takesInput: true },
  cut: { label: 'Cut', name: 'Cut', takesInput: false },
  auto: { label: 'Auto transition', name: 'Auto transition', takesInput: false },
};

// The input is whatever velocity the note arrives with, so one note can pick any camera.
export const VELOCITY = 'velocity';

const MAX_INPUT = 65535;

/**
 * Reads "program velocity", "preview 3" or "cut" (the @atem comment in a script).
 * A program or preview without an input takes it from the velocity.
 */
export function parseAtem(text) {
  const [action = '', input = ''] = String(text ?? '').trim().split(/\s+/);
  return normalizeAtem({ action, input });
}

export function formatAtem({ action, input }) {
  return ATEM_ACTIONS[action]?.takesInput ? `${action} ${input}` : action;
}

export function normalizeAtem({ action = '', input = '' } = {}) {
  action = String(action ?? '').trim();
  return {
    action,
    input: isAction(action) && ATEM_ACTIONS[action].takesInput ? String(input ?? '').trim() || VELOCITY : '',
  };
}

/**
 * Returns a problem with an action and input, or null.
 */
export function validateAtem({ action, input }) {
  if (!isAction(action)) {
    return 'Pick what the ATEM should do.';
  }
  if (ATEM_ACTIONS[action].takesInput && input !== VELOCITY && !isInputNumber(input)) {
    return `Input must be a whole number from 0 to ${MAX_INPUT}, or blank to use the velocity.`;
  }
  return null;
}

export function isInputNumber(input) {
  return /^\d{1,5}$/.test(String(input)) && Number(input) <= MAX_INPUT;
}

export function describeAtem({ action, input }) {
  const { label, takesInput } = ATEM_ACTIONS[action];
  if (!takesInput) {
    return label;
  }
  return input === VELOCITY ? `${label} from velocity` : `${label} to ${input}`;
}

function isAction(action) {
  return Object.hasOwn(ATEM_ACTIONS, action);
}
