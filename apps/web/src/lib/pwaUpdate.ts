/**
 * Service-worker update flow. A new build is downloaded in the background and waits; the page shows
 * an "Update" toast, and only the user's tap activates it (updateSW(true) reloads the page). The
 * worker is also asked to check for a new build every minute and whenever the page becomes visible.
 */
import { create } from 'zustand';

/** How often an open page asks the server for a newer service worker. */
export const UPDATE_CHECK_INTERVAL_MS = 60_000;

interface UpdateStore {
  /** A new build is installed and waiting. */
  needRefresh: boolean;
  /** Activates the waiting worker and reloads. Set once the worker is registered. */
  apply: (() => Promise<void>) | null;
  /**
   * A journey is running: no update toast (it would cover the Drive controls) and no reload of any
   * kind until it ends. Set by the Drive page.
   */
  hold: boolean;
  setNeedRefresh: (v: boolean) => void;
  setApply: (fn: (() => Promise<void>) | null) => void;
  setHold: (v: boolean) => void;
}

export const useUpdateStore = create<UpdateStore>((set) => ({
  needRefresh: false,
  apply: null,
  hold: false,
  setNeedRefresh: (needRefresh) => set({ needRefresh }),
  setApply: (apply) => set({ apply }),
  setHold: (hold) => set({ hold }),
}));

/** The update toast is shown only with a waiting build and no journey running. */
export function showUpdatePrompt(needRefresh: boolean, hold: boolean): boolean {
  return needRefresh && !hold;
}

/**
 * Starts the periodic and on-visibility update checks for a registration. Returns a cleanup function.
 * Exported separately so it can be tested without a service worker.
 */
export function watchForUpdates(
  registration: { update: () => Promise<unknown> },
  doc: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'> = document,
  intervalMs: number = UPDATE_CHECK_INTERVAL_MS,
): () => void {
  const check = () => {
    registration.update().catch(() => undefined); // offline: try again next time
  };
  const onVisible = () => {
    if (doc.visibilityState === 'visible') check();
  };
  const timer = setInterval(check, intervalMs);
  doc.addEventListener('visibilitychange', onVisible);
  return () => {
    clearInterval(timer);
    doc.removeEventListener('visibilitychange', onVisible);
  };
}

/**
 * Fallback for a missed toast: a downloaded update is activated on the next in-app navigation, but
 * never while Drive mode is open (a reload would end the drive).
 */
export function shouldAutoApply(pathname: string, needRefresh: boolean): boolean {
  return needRefresh && pathname !== '/drive' && !pathname.startsWith('/drive/');
}

/** Registers the service worker (production builds only) and wires it into the update store. */
export async function registerServiceWorker(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  const { registerSW } = await import('virtual:pwa-register');
  const updateSW = registerSW({
    onNeedRefresh() {
      useUpdateStore.getState().setNeedRefresh(true);
    },
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      // Ask for a newer build right away (a plain reload does not always trigger the browser's own
      // check on a long-lived tab), then keep checking, and re-check when the network returns.
      registration.update().catch(() => undefined);
      watchForUpdates(registration);
      window.addEventListener('online', () => registration.update().catch(() => undefined));
    },
  });
  useUpdateStore.getState().setApply(() => updateSW(true));
  void warmCorridorCache();
}

/** Fetches the corridor index and files once so the network-first cache holds them for offline Drive mode. */
async function warmCorridorCache(): Promise<void> {
  try {
    const res = await fetch('/corridors/index.json');
    if (!res.ok) return;
    const index = (await res.json()) as { corridors?: Array<{ id: string }> };
    await Promise.all((index.corridors ?? []).map((c) => fetch(`/corridors/${c.id}.json`)));
  } catch {
    // offline or no worker yet: Drive mode fetches them itself when it starts
  }
}
