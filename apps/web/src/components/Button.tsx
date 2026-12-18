import { ArrowRight, ArrowUpRight } from 'lucide-react';
import type { ButtonHTMLAttributes, PointerEvent, ReactNode } from 'react';
import { Link } from 'react-router';
import { cn } from '../lib/cn';

type Variant = 'primary' | 'secondary';
type Size = 'md' | 'lg';

interface CommonProps {
  variant?: Variant;
  size?: Size;
  /** Show the raised arrow tile (the design's signature). Default true. */
  arrow?: boolean;
  /** Use an up-right arrow (opens something outside the page). */
  external?: boolean;
  className?: string;
  children: ReactNode;
}

const MAX_TILT_DEG = 9;

/** Tilts a 3D button towards the pointer (CSS variables only: no re-render, compositor friendly). */
export const tiltHandlers = {
  onPointerMove(e: PointerEvent<HTMLElement>) {
    if (e.pointerType === 'touch') return;
    const el = e.currentTarget;
    const r = el.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width - 0.5;
    const py = (e.clientY - r.top) / r.height - 0.5;
    el.style.setProperty('--ry', `${(px * 2 * MAX_TILT_DEG).toFixed(2)}deg`);
    el.style.setProperty('--rx', `${(-py * 2 * MAX_TILT_DEG).toFixed(2)}deg`);
  },
  onPointerLeave(e: PointerEvent<HTMLElement>) {
    e.currentTarget.style.setProperty('--rx', '0deg');
    e.currentTarget.style.setProperty('--ry', '0deg');
  },
};

function classes({ variant = 'primary', size = 'md', className }: CommonProps) {
  const h = size === 'lg' ? 'min-h-14 text-[17px]' : 'min-h-12 text-[15px]';
  return {
    root: cn(
      'btn3d group inline-flex items-stretch overflow-hidden rounded-[10px] font-semibold focus-visible:outline-offset-4',
      variant === 'primary' ? 'btn3d-primary' : 'btn3d-glass',
      h,
      className,
    ),
    label: cn('flex items-center px-5', size === 'lg' && 'px-6'),
    tile: cn(
      'm-1.5 flex aspect-square items-center justify-center rounded-[7px] transition-transform duration-200',
      variant === 'primary'
        ? 'bg-white/20 shadow-[0_1px_0_rgb(255_255_255/0.45)_inset,0_0_0_1px_rgb(255_255_255/0.25)]'
        : 'bg-ink-900 text-white',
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

/** Tactile 3D button with a raised arrow tile. Renders a router Link, an anchor or a button. */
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
      <Link
        to={to}
        className={c.root}
        data-testid={rest['data-testid']}
        onClick={rest.onClick}
        {...tiltHandlers}
      >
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
        {...tiltHandlers}
        {...(external ? { target: '_blank', rel: 'noreferrer noopener' } : {})}
      >
        {inner}
      </a>
    );
  }
  return (
    <button type="button" className={c.root} {...tiltHandlers} {...rest}>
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
    'group inline-flex items-center gap-2 text-[15px] font-medium text-ink-900 underline decoration-ink-400/50 decoration-1 underline-offset-[6px] transition-colors hover:text-brand-600 hover:decoration-brand-500',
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
