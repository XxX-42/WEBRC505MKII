/** Display the shortest decimal that maps back to the very same Native float.
 * Never round the stored parameter vector or a still-unconfirmed JS target. */
export function nativeFxDisplayValue(value: number): number {
  if (!Number.isFinite(value) || Number.isInteger(value) || Math.fround(value) !== value) return value;
  for (let digits = 1; digits <= 9; digits++) {
    const candidate = Number(value.toPrecision(digits));
    if (Math.fround(candidate) === value) return candidate;
  }
  return value;
}

/** Compare the authored controls, not transport-derived values added by the host adapter. */
export function sameNativeControlSnapshot(
  actual: Record<string, number> | null | undefined,
  expected: Record<string, number>,
  effectId: string,
  overrides: Record<string, number>,
): boolean {
  if (!actual) return false;
  const authored = (key: string) => key !== 'official_bpm' && key !== 'official_quarter_notes_per_measure' &&
    !(effectId === 'step_slicer' && key === 'bpm' && !Object.prototype.hasOwnProperty.call(overrides, 'bpm'));
  const actualKeys = Object.keys(actual).filter(authored).sort();
  const expectedKeys = Object.keys(expected).filter(authored).sort();
  // The native control bus stores float32. Comparing a decimal drag target
  // (e.g. 0.3 s) as a JS double leaves an otherwise exact ACK pending forever.
  return actualKeys.length === expectedKeys.length && actualKeys.every((key, index) =>
    key === expectedKeys[index] && Number.isFinite(actual[key]) && Number.isFinite(expected[key]) &&
    Math.fround(actual[key]!) === Math.fround(expected[key]!));
}
