import { Link } from 'react-router';
import { Logo } from './Logo';
import { LinkArrow } from './Button';

export const GITHUB_URL = 'https://github.com/Virtuoso-8051/Kohra-Kavach';

const LINKS: ReadonlyArray<{ to: string; label: string }> = [
  { to: '/drive', label: 'Drive mode' },
  { to: '/control', label: 'Control Room' },
  { to: '/lab', label: 'Fog Lab' },
  { to: '/replay', label: 'Replay' },
  { to: '/diag', label: 'Diagnostics' },
];

export function Footer() {
  return (
    <footer className="relative border-t border-mist-200 bg-mist-100">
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
          <p className="mt-4 text-[13px] leading-relaxed text-ink-400">
            Demo video: coming with the final submission.
          </p>
        </div>
      </div>
      <div className="border-t border-mist-200">
        <p className="mx-auto max-w-[1320px] px-5 py-5 text-[13px] text-ink-400 sm:px-8">
          Kohra Kavach is a research prototype. It supports drivers; it never replaces careful
          driving.
        </p>
      </div>
    </footer>
  );
}
