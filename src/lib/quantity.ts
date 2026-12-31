/**
 * Shared fractional & decimal quantity helpers for POS and Inventory.
 * Quantities are normalized to 3 decimal places to prevent floating-point drift
 * (e.g., 0.1 + 0.2 -> 0.3, 1.5 - 0.25 -> 1.25, 1/3 -> 0.333).
 */
export function roundQty(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 1000) / 1000;
}

export function formatQty(value: number): string {
  const rounded = roundQty(value);
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

/**
 * Parses user-typed decimal, fraction, or mixed-number quantities:
 * e.g. "0.5" -> 0.5, "1/2" -> 0.5, "3/4" -> 0.75, "1 1/2" -> 1.5, "2.25" -> 2.25.
 * Returns null when the string is empty or cannot be parsed cleanly.
 */
export function parseQtyInput(raw: string): number | null {
  const trimmed = raw.trim().replace(/,/g, '.');
  if (!trimmed) return null;

  // Mixed number: "1 1/2"
  const mixedMatch = trimmed.match(/^(-?\d+)\s+(\d+)\s*\/\s*(\d+)$/);
  if (mixedMatch) {
    const whole = Number(mixedMatch[1]);
    const num = Number(mixedMatch[2]);
    const den = Number(mixedMatch[3]);
    if (den <= 0) return null;
    const sign = whole < 0 ? -1 : 1;
    return roundQty(whole + sign * (num / den));
  }

  // Simple fraction: "1/2", "3/4"
  const fracMatch = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
  if (fracMatch) {
    const num = Number(fracMatch[1]);
    const den = Number(fracMatch[2]);
    if (den <= 0) return null;
    return roundQty(num / den);
  }

  // Decimal or integer
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return roundQty(parsed);
}
