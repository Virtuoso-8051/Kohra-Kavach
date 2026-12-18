import { Menu, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { NavLink, useLocation } from 'react-router';
import { cn } from '../lib/cn';
import { Button } from './Button';
import { Logo } from './Logo';

const NAV = [
  { to: '/drive', label: 'Drive' },
  { to: '/control', label: 'Control Room' },
  { to: '/lab', label: 'Fog Lab' },
  { to: '/replay', label: 'Replay' },
  { to: '/diag', label: 'Diagnostics' },
] as const;

export function Header() {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const { pathname } = useLocation();

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <header
      className={cn(
        'sticky top-0 z-40 transition-[background-color,box-shadow] duration-300',
        scrolled || open
          ? 'bg-mist-50/90 shadow-[0_1px_0_var(--color-mist-200)] backdrop-blur-md'
          : 'bg-transparent',
      )}
    >
      <div className="mx-auto flex h-16 max-w-[1320px] items-center justify-between gap-4 px-5 sm:px-8">
        <Logo />
        <nav aria-label="Main" className="hidden items-center gap-1 lg:flex">
          {NAV.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              className={({ isActive }) =>
                cn(
                  'label-caps rounded-sm px-3 py-2 transition-colors hover:text-brand-600',
                  isActive ? 'text-ink-900' : 'text-ink-600',
                )
              }
            >
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="flex items-center gap-3">
          <Button to="/drive" size="md" className="hidden sm:inline-flex" data-testid="header-cta">
            Try Drive mode
          </Button>
          <button
            type="button"
            className="inline-flex size-11 items-center justify-center rounded-sm border border-mist-300 bg-white lg:hidden"
            aria-label={open ? 'Close menu' : 'Open menu'}
            aria-expanded={open}
            aria-controls="mobile-nav"
            onClick={() => setOpen((o) => !o)}
          >
            {open ? <X className="size-5" aria-hidden /> : <Menu className="size-5" aria-hidden />}
          </button>
        </div>
      </div>
      {open && (
        <nav
          id="mobile-nav"
          aria-label="Main"
          className="border-t border-mist-200 bg-mist-50 px-5 pb-5 pt-2 lg:hidden"
        >
          <ul className="flex flex-col">
            {NAV.map((n) => (
              <li key={n.to}>
                <NavLink
                  to={n.to}
                  className="flex min-h-12 items-center border-b border-mist-200 text-[17px] font-medium text-ink-900"
                >
                  {n.label}
                </NavLink>
              </li>
            ))}
          </ul>
          <Button to="/drive" className="mt-4 w-full justify-between">
            Try Drive mode
          </Button>
        </nav>
      )}
    </header>
  );
}
