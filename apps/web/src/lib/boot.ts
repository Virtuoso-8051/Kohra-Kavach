/**
 * Boot signal shared by the preloader and the landing page: the preloader finishes when fonts are
 * ready and the landing page has mounted; the hero starts its headline reveal when it is done.
 */
import { create } from 'zustand';

interface BootStore {
  /** The first route has rendered. */
  routeReady: boolean;
  /** The preloader is gone (or never shown): intro animations may start. */
  introReady: boolean;
  markRouteReady: () => void;
  markIntroReady: () => void;
}

export const useBootStore = create<BootStore>((set) => ({
  routeReady: false,
  introReady: false,
  markRouteReady: () => set({ routeReady: true }),
  markIntroReady: () => set({ introReady: true }),
}));

/** True when index.html decided to show the fog-lamp preloader for this page load. */
export function bootGlowActive(): boolean {
  return (
    typeof document !== 'undefined' && document.documentElement.getAttribute('data-boot') === 'glow'
  );
}

/** Progress (0–100) the static boot screen had reached before React took over. */
export function bootProgress(): number {
  const raw =
    typeof document !== 'undefined' ? document.documentElement.getAttribute('data-boot-pct') : null;
  const n = raw === null ? 0 : Number(raw);
  return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
}

export function endBoot(): void {
  try {
    sessionStorage.setItem('kk.booted', '1');
  } catch {
    /* storage unavailable */
  }
  document.documentElement.removeAttribute('data-boot');
  document.documentElement.removeAttribute('data-boot-pct');
}
