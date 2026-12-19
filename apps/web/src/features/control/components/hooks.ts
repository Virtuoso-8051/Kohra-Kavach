/** Shared hooks for the Control Room panels (live state sampled at a steady rate). */
import { useEffect, useMemo, useState } from 'react';
import { activeHazards, useControlStore } from '../store';
import { vehicleBook } from '../vehicles';
import { GHOST_CORRIDOR } from '../ghostFleet';

/** Re-render on a fixed period (KPIs, relative times). */
export function useNow(periodMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), periodMs);
    return () => clearInterval(id);
  }, [periodMs]);
  return now;
}

export interface ProtectedCounts {
  real: number;
  virtual: number;
  total: number;
  /** Online vehicles in each view. */
  zone: number;
  yamuna: number;
}

/** Vehicles online now (heard in the last 10 s), real phones vs Ghost Fleet virtual vehicles. */
export function useProtected(periodMs = 1000): ProtectedCounts {
  const now = useNow(periodMs);
  return useMemo(() => {
    const all = vehicleBook.protectedNow(now);
    const y = vehicleBook.protectedNow(now, (t) => t.corridor === GHOST_CORRIDOR);
    const yamuna = y.real + y.virtual;
    const total = all.real + all.virtual;
    return { ...all, total, yamuna, zone: total - yamuna };
  }, [now]);
}

/** Active hazards across both views. */
export function useActiveHazards() {
  const now = useNow();
  const bands = useControlStore((s) => s.bands);
  return useMemo(() => activeHazards(bands, now), [bands, now]);
}
