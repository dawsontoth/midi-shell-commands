const invocationMap = new Map();

const recently = 1000; // once per second.

/**
 * Whether a script already ran in the last second. For scripts that use the velocity, pass it as the variant:
 * a different velocity is a different request (camera 1, then camera 2), so it always runs.
 */
export function recentlyInvoked(script, now = Date.now(), variant = undefined) {
  const last = invocationMap.get(script);
  if (last && last.variant === variant && last.at + recently > now) {
    return true;
  }
  invocationMap.set(script, { at: now, variant });
  return false;
}
