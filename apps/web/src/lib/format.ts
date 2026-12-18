/** Number and distance formatting for the UI (Indian digit grouping, glanceable rounding). */

const intFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

export function formatInt(n: number): string {
  return intFormat.format(Math.round(n));
}

export function formatFixed(n: number, digits: number): string {
  return n.toLocaleString('en-IN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/** Round to the nearest multiple of `step`. */
export function roundTo(n: number, step: number): number {
  return Math.round(n / step) * step;
}

/** Smallest "nice" axis maximum >= n (1, 2, 2.5 or 5 times a power of ten). */
export function niceCeil(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(n));
  for (const m of [1, 2, 2.5, 5, 10]) {
    if (m * pow >= n) return m * pow;
  }
  return 10 * pow;
}

export interface DistanceParts {
  value: string;
  unit: 'm' | 'km';
}

/**
 * Driver-facing distance. Below 1 km: metres rounded to 10 m (5 m under 100 m), so the number
 * doesn't flicker; from 1 km: kilometres with one decimal.
 */
export function distanceParts(m: number): DistanceParts {
  if (!Number.isFinite(m)) return { value: '–', unit: 'm' };
  const v = Math.max(0, m);
  if (v >= 995) return { value: formatFixed(v / 1000, 1), unit: 'km' };
  return { value: formatInt(roundTo(v, v < 100 ? 5 : 10)), unit: 'm' };
}

export function formatDuration(s: number): string {
  if (!Number.isFinite(s)) return '–';
  return `${Math.max(0, Math.round(s))} s`;
}

/** Chainage in km with one decimal, e.g. 84320 -> "84.3". */
export function formatKm(chainageM: number): string {
  return formatFixed(chainageM / 1000, 1);
}
