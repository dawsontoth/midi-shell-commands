/**
 * Many controllers say "key released" with a Note On at velocity 0. An ATEM command must not act on that:
 * letting go of a pad would cut a second time, or put input 0 (Black) on air.
 * Binding a command to exactly velocity 0 still works, unless the velocity is its input.
 */
export function isIgnoredRelease(msg, { kind, usesVelocity }, matchedExactly) {
  if (kind !== 'atem' || msg.velocity !== 0) {
    return false;
  }
  return usesVelocity || (msg._type === 'noteon' && !matchedExactly);
}
