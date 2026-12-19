/**
 * Amplify Hosting rules for the single-page PWA: rewrite client routes (/drive, /control, /lab ...)
 * to index.html while serving real files, and security headers on every response.
 */

/**
 * Files with these extensions are served as-is; any other path is an app route. Extends the
 * standard Amplify SPA list with what this app ships: voice clips (mp3), PWA manifest, corridor
 * JSON/GeoJSON, 3D assets (glb/gltf/ktx2/bin), wasm decoders, fonts and media.
 */
export const STATIC_EXTENSIONS = [
  'css', 'gif', 'ico', 'jpg', 'jpeg', 'js', 'json', 'map', 'mp3', 'png', 'svg', 'txt', 'webmanifest',
  'webp', 'woff', 'woff2', 'avif', 'bin', 'csv', 'geojson', 'glb', 'gltf', 'ktx2', 'mjs', 'mp4',
  'ogg', 'otf', 'pdf', 'ttf', 'wasm', 'wav', 'webm', 'xml', 'ndjson', 'hdr', 'exr',
] as const;

export interface AmplifyRule {
  source: string;
  target: string;
  status: string;
}

/** Amplify's documented SPA rewrite, built from STATIC_EXTENSIONS. */
export function spaRewriteRule(extensions: readonly string[] = STATIC_EXTENSIONS): AmplifyRule {
  for (const ext of extensions) {
    if (!/^[a-z0-9]+$/.test(ext)) throw new Error(`invalid extension: ${ext}`);
  }
  return {
    source: `</^[^.]+$|\\.(?!(${extensions.join('|')})$)([^.]+$)/>`,
    target: '/index.html',
    status: '200',
  };
}

export const SECURITY_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // The Amazon Location API key is referrer-restricted, so map requests must carry the origin.
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // Drive mode needs GPS, motion sensors and the screen wake lock; nothing else is delegated.
  { key: 'Permissions-Policy', value: 'geolocation=(self), accelerometer=(self), gyroscope=(self), screen-wake-lock=(self)' },
];

/** Amplify custom headers YAML (same format as customHttp.yml). */
export function customHeadersYaml(headers: ReadonlyArray<{ key: string; value: string }> = SECURITY_HEADERS): string {
  const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const lines = ['customHeaders:', "  - pattern: '**'", '    headers:'];
  for (const h of headers) {
    lines.push(`      - key: ${quote(h.key)}`, `        value: ${quote(h.value)}`);
  }
  // The app shell, service worker and runtime config must always revalidate, otherwise a reload
  // keeps serving an old build (hashed assets under /assets stay long-cacheable).
  for (const p of ['/index.html', '/sw.js', '/registerSW.js', '/config.json', '/manifest.webmanifest', '/']) {
    lines.push(`  - pattern: ${quote(p)}`, '    headers:', `      - key: 'Cache-Control'`, `        value: 'no-cache, no-store, must-revalidate'`);
  }
  return `${lines.join('\n')}\n`;
}
