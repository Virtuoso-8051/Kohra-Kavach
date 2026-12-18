import { useEffect } from 'react';
import { Outlet, ScrollRestoration, useLocation } from 'react-router';
import { Footer } from '../components/Footer';
import { Header } from '../components/Header';
import { Preloader } from '../components/Preloader';
import { UpdatePrompt } from '../components/UpdatePrompt';
import { useBootStore } from '../lib/boot';

/** Drive mode owns the whole screen (no site header or footer). */
export function RootLayout() {
  const { pathname } = useLocation();
  const immersive = pathname === '/drive' || pathname.startsWith('/drive/');
  const markRouteReady = useBootStore((s) => s.markRouteReady);
  useEffect(() => {
    markRouteReady();
  }, [markRouteReady]);

  return (
    <>
      <a
        href="#main"
        className="sr-only z-[60] rounded-sm bg-ink-900 px-4 py-3 text-white focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to content
      </a>
      <Preloader />
      {!immersive && <Header />}
      <Outlet />
      {!immersive && <Footer />}
      <ScrollRestoration />
      <UpdatePrompt />
    </>
  );
}
