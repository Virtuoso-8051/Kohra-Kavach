import { ArrowRight, ArrowUpRight } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Link } from 'react-router';
import { cn } from '../lib/cn';

type Variant = 'primary' | 'secondary';
type Size = 'md' | 'lg';

interface CommonProps {
  variant?: Variant;
  size?: Size;
  /** Show the separate arrow tile (the design's signature). Default true. */
  arrow?: boolean;
  /** Use an up-right arrow (opens something outside the page). */
  external?: boolean;
  className?: string;
  children: ReactNode;
}

const base =
  'group inline-flex items-stretch overflow-hidden rounded-[2px] font-medium transition-[transform,box-shadow] duration-200 ease-out-soft active:translate-y-px focus-visible:outline-offset-4';

function classes({ variant = 'primary', size = 'md', className }: CommonProps): {
  root: string;
  label: string;
  tile: string;
} {
  const h = size === 'lg' ? 'min-h-14 text-[17px]' : 'min-h-12 text-[15px]';
  return {
    root: cn(
      base,
      h,
      variant === 'primary'
        ? 'bg-ink-900 text-white hover:shadow-lift'
        : 'border border-ink-900 bg-transparent text-ink-900 hover:bg-white',
      className,
    ),
    label: cn('flex items-center px-5', size === 'lg' && 'px-6'),
    tile: cn(
      'flex aspect-square items-center justify-center transition-colors duration-200',
      variant === 'primary'
        ? 'bg-brand-500 text-white group-hover:bg-brand-600'
        : 'border-l border-ink-900 text-ink-900 group-hover:bg-ink-900 group-hover:text-white',
    ),
  };
}

function Arrow({ external }: { external?: boolean }) {
  const Icon = external ? ArrowUpRight : ArrowRight;
  return (
    <Icon
      className="size-5 transition-transform duration-200 group-hover:translate-x-0.5"
      aria-hidden
    />
  );
}

interface LinkButtonProps extends CommonProps {
  to?: string;
  href?: string;
  onClick?: () => void;
  'data-testid'?: string;
}

/** Rectangular pill button with a separate arrow tile. Renders a router Link, an anchor or a button. */
export function Button(
  props: LinkButtonProps & Omit<ButtonHTMLAttributes<HTMLButtonElement>, keyof LinkButtonProps>,
) {
  const { variant, size, arrow = true, external, className, children, to, href, ...rest } = props;
  const c = classes({ variant, size, className, children });
  const inner = (
    <>
      <span className={c.label}>{children}</span>
      {arrow && (
        <span className={c.tile} aria-hidden>
          <Arrow external={external} />
        </span>
      )}
    </>
  );
  if (to) {
    return (
      <Link to={to} className={c.root} data-testid={rest['data-testid']} onClick={rest.onClick}>
        {inner}
      </Link>
    );
  }
  if (href) {
    return (
      <a
        href={href}
        className={c.root}
        data-testid={rest['data-testid']}
        {...(external ? { target: '_blank', rel: 'noreferrer noopener' } : {})}
      >
        {inner}
      </a>
    );
  }
  return (
    <button type="button" className={c.root} {...rest}>
      {inner}
    </button>
  );
}

/** Text link with an arrow: the "next" action of a section. */
export function LinkArrow({
  to,
  href,
  children,
  className,
  external,
  ...rest
}: {
  to?: string;
  href?: string;
  children: ReactNode;
  className?: string;
  external?: boolean;
  'data-testid'?: string;
}) {
  const cls = cn(
    'group inline-flex items-center gap-2 text-[15px] font-medium text-ink-900 underline decoration-mist-300 decoration-1 underline-offset-[6px] transition-colors hover:decoration-brand-500 hover:text-brand-600',
    className,
  );
  const icon = <Arrow external={external} />;
  if (to)
    return (
      <Link to={to} className={cls} {...rest}>
        {children}
        {icon}
      </Link>
    );
  return (
    <a
      href={href}
      className={cls}
      {...(external ? { target: '_blank', rel: 'noreferrer noopener' } : {})}
      {...rest}
    >
      {children}
      {icon}
    </a>
  );
}
