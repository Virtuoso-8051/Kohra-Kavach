import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

/** Page background (mist-50): manifest background and theme colour. */
const MIST_50 = '#F7F7F5';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'script-defer',
      includeAssets: ['favicon.svg', 'icons/apple-touch-icon.png', 'robots.txt'],
      manifest: {
        id: '/',
        name: 'Kohra Kavach',
        short_name: 'Kavach',
        description: "Invisible brake lights for India's fog highways.",
        lang: 'en-IN',
        dir: 'ltr',
        start_url: '/drive',
        scope: '/',
        display: 'standalone',
        orientation: 'any',
        background_color: MIST_50,
        theme_color: MIST_50,
        categories: ['navigation', 'travel', 'utilities'],
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icons/maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
          { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        shortcuts: [
          { name: 'Drive mode', short_name: 'Drive', url: '/drive' },
          { name: 'Diagnostics', short_name: 'Diag', url: '/diag' },
        ],
      },
      workbox: {
        // App shell: every built asset, including the self-hosted fonts, so Drive mode works offline.
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,webmanifest,txt}'],
        globIgnores: ['**/config.json', '**/config.example.json', 'voice/**', 'corridors/**'],
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/^\/voice\//, /^\/corridors\//, /^\/config\.json$/],
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            // Endpoints change on every deploy: always try the network first.
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname === '/config.json',
            handler: 'NetworkFirst',
            options: {
              cacheName: 'kk-config',
              networkTimeoutSeconds: 4,
              expiration: { maxEntries: 2 },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            // Voice manifests can change when the library is regenerated.
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin && url.pathname.startsWith('/voice/') && url.pathname.endsWith('/manifest.json'),
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'kk-voice-manifest',
              expiration: { maxEntries: 8 },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            // Voice clips are immutable once generated: cache first, available offline.
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith('/voice/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'kk-voice',
              expiration: { maxEntries: 400 },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith('/corridors/'),
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'kk-corridors',
              expiration: { maxEntries: 20 },
              cacheableResponse: { statuses: [200] },
            },
          },
        ],
      },
    }),
  ],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 900,
  },
  server: { port: 5173 },
  preview: { port: 4173 },
});
