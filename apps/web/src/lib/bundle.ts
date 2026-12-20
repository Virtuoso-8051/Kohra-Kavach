/**
 * Which JavaScript is actually running on this phone. Vite stamps the build time into the bundle
 * (`define` in vite.config.ts). config.json's buildId cannot tell: it is fetched network-first, so it
 * always names the latest deploy, even while an old service-worker cache still serves old code.
 */
declare const __KK_BUNDLE__: string | undefined;

/** ISO time at which this bundle was built; null in the dev server and in unit tests. */
export const BUNDLE_BUILT_ISO: string | null =
  typeof __KK_BUNDLE__ === 'string' ? __KK_BUNDLE__ : null;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => String(n).padStart(2, '0');

/** "20 Dec 12:15" in the phone's local time; "dev" without a stamp. */
export function bundleLabel(iso: string | null = BUNDLE_BUILT_ISO): string {
  if (!iso) return 'dev';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'dev';
  return `${two(d.getDate())} ${MONTHS[d.getMonth()]} ${two(d.getHours())}:${two(d.getMinutes())}`;
}
