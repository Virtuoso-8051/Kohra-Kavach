import { Link } from 'react-router';
import { Logo } from './Logo';
import { LinkArrow } from './Button';

export const GITHUB_URL = 'https://github.com/Virtuoso-8051/Kohra-Kavach';
export const DEMO_VIDEO_URL = 'https://youtu.be/VIDEO_ID_TBD';

const LINKS: ReadonlyArray<{ to: string; label: string }> = [
  { to: '/drive', label: 'Drive mode' },
  { to: '/control', label: 'Control Room' },
  { to: '/lab', label: 'Fog Lab' },
  { to: '/diag', label: 'Diagnostics' },
];

export function Footer() {
  return (
    <footer className="glass relative mt-10 rounded-t-[28px] border-b-0">
      <div className="mx-auto grid max-w-[1320px] gap-10 px-5 py-14 sm:px-8 md:grid-cols-[1.4fr_1fr_1fr]">
        <div>
          <Logo />
          <p className="mt-4 max-w-sm text-[15px] leading-relaxed text-ink-600">
            Invisible brake lights for India&apos;s fog highways. Built on AWS for the WeMakeDevs
            hackathon.
          </p>
        </div>
        <nav aria-label="Product">
          <p className="label-caps mb-4 text-ink-400">Product</p>
          <ul className="space-y-1">
            {LINKS.map((l) => (
              <li key={l.to}>
                <Link
                  to={l.to}
                  className="inline-flex min-h-9 items-center text-[15px] text-ink-900 hover:text-brand-600"
                >
                  {l.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div>
          <p className="label-caps mb-4 text-ink-400">Open source</p>
          <LinkArrow href={GITHUB_URL} external data-testid="footer-github">
            GitHub repository
          </LinkArrow>
          <div className="mt-3">
            <LinkArrow href={DEMO_VIDEO_URL} external data-testid="footer-video">
              Demo video
            </LinkArrow>
          </div>
        </div>
      </div>
      <div className="border-t border-ink-400/15">
        <p className="mx-auto max-w-[1320px] px-5 pt-5 text-[13px] text-ink-400 sm:px-8">
          Kohra Kavach is a research prototype. It supports drivers; it never replaces careful
          driving.
        </p>
        <p
          className="mx-auto max-w-[1320px] px-5 pb-5 pt-1 text-[13px] text-ink-400 sm:px-8"
          data-testid="footer-credits"
        >
          Credits: 3D vehicles from the Car Kit by{' '}
          <a
            href="https://kenney.nl/assets/car-kit"
            target="_blank"
            rel="noreferrer noopener"
            className="underline decoration-ink-400/40 underline-offset-2 hover:text-ink-600"
          >
            Kenney
          </a>{' '}
          (CC0, public domain), recoloured and fitted to real-world sizes.
        </p>
      </div>
    </footer>
  );
}
