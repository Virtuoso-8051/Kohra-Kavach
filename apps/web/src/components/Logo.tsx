import { Link } from 'react-router';
import { cn } from '../lib/cn';

/** The fog-lamp shield mark (same artwork as favicon.svg). */
export function LogoMark({ className, title }: { className?: string; title?: string }) {
  return (
    <svg
      viewBox="0 0 64 64"
      className={cn('size-8 shrink-0', className)}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      <defs>
        <radialGradient id="kk-lamp" cx="32" cy="23" r="17" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#FFE27A" />
          <stop offset="0.28" stopColor="#FCC202" stopOpacity="0.95" />
          <stop offset="1" stopColor="#FCC202" stopOpacity="0" />
        </radialGradient>
        <clipPath id="kk-shield">
          <path d="M32 4 54 11v19c0 14.5-9.4 24.6-22 30C19.4 54.6 10 44.5 10 30V11Z" />
        </clipPath>
      </defs>
      <path d="M32 4 54 11v19c0 14.5-9.4 24.6-22 30C19.4 54.6 10 44.5 10 30V11Z" fill="#0B0F14" />
      <g clipPath="url(#kk-shield)">
        <path d="M30.6 27h2.8L46 62H18Z" fill="#C9D8EC" opacity="0.4" />
        <path
          d="M31.6 31h.8l.3 4h-1.4ZM31.2 39h1.6l.5 6h-2.6ZM30.6 49h2.8l.7 9h-4.2Z"
          fill="#F7F7F5"
          opacity="0.85"
        />
        <circle cx="32" cy="23" r="17" fill="url(#kk-lamp)" />
        <path d="M10 27.5h44M10 31h44" stroke="#F7F7F5" strokeOpacity="0.18" strokeWidth="1.2" />
      </g>
    </svg>
  );
}

/** Product mark with the English name and the Devanagari name. */
export function Logo({
  className,
  to = '/',
  light = false,
}: {
  className?: string;
  to?: string;
  light?: boolean;
}) {
  return (
    <Link
      to={to}
      className={cn('inline-flex items-center gap-2.5 rounded-sm', className)}
      aria-label="Kohra Kavach, home"
    >
      <LogoMark />
      <span className="flex flex-col leading-none">
        <span
          className={cn(
            'text-[17px] font-semibold tracking-tight',
            light ? 'text-white' : 'text-ink-900',
          )}
        >
          Kohra Kavach
        </span>
        <span
          lang="hi"
          className={cn('mt-0.5 text-[11px] font-medium', light ? 'text-white/70' : 'text-ink-400')}
        >
          कोहरा कवच
        </span>
      </span>
    </Link>
  );
}
