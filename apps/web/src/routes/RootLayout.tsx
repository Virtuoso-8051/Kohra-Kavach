import { useEffect, useRef } from 'react';
import { Outlet, ScrollRestoration, useLocation } from 'react-router';
import { AmbientBackground } from '../components/AmbientBackground';
import { Footer } from '../components/Footer';
import { Header } from '../components/Header';
import { Preloader } from '../components/Preloader';
import { UpdatePrompt } from '../components/UpdatePrompt';
import { useBootStore } from '../lib/boot';
import { shouldAutoApply, useUpdateStore } from '../lib/pwaUpdate';

/** Drive mode owns the whole screen (no site header or footer). */
export function RootLayout() {
  const { pathname } = useLocation();
  const immersive = pathname === '/drive' || pathname.startsWith('/drive/');
  const marketing = pathname === '/' || pathname === '/diag';
  const markRouteReady = useBootStore((s) => s.markRouteReady);
  useEffect(() => {
    markRouteReady();
  }, [markRouteReady]);

  // A waiting update that the user ignored is activated on their next navigation.
  const firstPath = useRef(pathname);
  useEffect(() => {
    if (firstPath.current === pathname) return;
    firstPath.current = pathname;
    const { needRefresh, apply } = useUpdateStore.getState();
    if (apply && shouldAutoApply(pathname, needRefresh)) void apply();
  }, [pathname]);

  // A new build that finishes downloading while the user is NOT in Drive mode is activated at once,
  // so a plain reload shows the latest site. Drive keeps the manual "Update" bar: a reload there would end a journey.
  useEffect(() => {
    const apply = () => {
      const { needRefresh, apply: doApply } = useUpdateStore.getState();
      if (doApply && shouldAutoApply(window.location.pathname, needRefresh)) void doApply();
    };
    apply();
    return useUpdateStore.subscribe(apply);
  }, []);

  return (
    <>
      <a
        href="#main"
        className="sr-only z-[60] rounded-sm bg-ink-900 px-4 py-3 text-white focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to content
      </a>
      <Preloader />
      {marketing && <AmbientBackground valley={pathname === '/'} />}
      {!immersive && <Header />}
      <Outlet />
      {!immersive && <Footer />}
      <ScrollRestoration />
      <UpdatePrompt />
    </>
  );
}
