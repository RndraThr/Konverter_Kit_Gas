/**
 * The next item still to check after position `from`, going forward and
 * wrapping past the end, so items skipped earlier come last; -1 when none is left.
 */
export function nextOpenIndex(length: number, from: number, isOpen: (index: number) => boolean): number {
  for (let step = 1; step <= length; step++) {
    const i = (from + step) % length;
    if (isOpen(i)) return i;
  }
  return -1;
}
