/** Small controls of the Fog Lab deck: slider with a live value bubble, segmented pill, switch. */
import { useId, type CSSProperties, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

const THUMB_PX = 24;

/** Native range input (keyboard and touch work as usual) with a value bubble riding on the thumb. */
export function LabSlider({
  label,
  hint,
  value,
  min,
  max,
  step = 1,
  onChange,
  bubble,
  valueText,
  minLabel,
  maxLabel,
  testId,
  tone = 'brand',
}: {
  label: string;
  /** Short live note on the right of the label. */
  hint?: ReactNode;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange(v: number): void;
  /** Text in the bubble, e.g. "30 m". */
  bubble: string;
  /** Text for assistive tech; defaults to the bubble text. */
  valueText?: string;
  minLabel?: string;
  maxLabel?: string;
  testId?: string;
  tone?: 'brand' | 'teal';
}) {
  const id = useId();
  const pct = Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100));
  const style = {
    '--fill': `${pct}%`,
    ...(tone === 'teal' ? { '--lab-fill-a': '#5eead4', '--lab-fill-b': '#0d9488' } : {}),
  } as CSSProperties;
  // Keep the bubble over the thumb: the thumb travels the track width minus its own width.
  const left = `calc(${pct}% + ${((50 - pct) / 100) * THUMB_PX}px)`;
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="whitespace-nowrap text-[13.5px] font-semibold text-ink-900">
          {label}
        </label>
        {hint !== undefined && (
          <span className="min-w-0 truncate text-right text-[12.5px] text-ink-600">{hint}</span>
        )}
      </div>
      <div className="relative mt-1 pt-[26px]">
        <output
          htmlFor={id}
          className="lab-bubble"
          style={{ left }}
          data-testid={`${testId}-value`}
        >
          {bubble}
        </output>
        <input
          id={id}
          type="range"
          className="lab-range"
          min={min}
          max={max}
          step={step}
          value={value}
          style={style}
          data-testid={testId}
          aria-valuetext={valueText ?? bubble}
          onChange={(e) => onChange(Number(e.currentTarget.value))}
        />
      </div>
      {(minLabel !== undefined || maxLabel !== undefined) && (
        <div className="-mt-1 flex justify-between text-[11.5px] text-ink-600">
          <span>{minLabel}</span>
          <span>{maxLabel}</span>
        </div>
      )}
    </div>
  );
}

export interface SegOption<T extends string | number> {
  readonly id: T;
  readonly label: ReactNode;
  /** Accessible name when the label is not plain text. */
  readonly title?: string;
  readonly testId?: string;
}

/** Radio group drawn as a pill of buttons. */
export function Segmented<T extends string | number>({
  label,
  options,
  value,
  onChange,
  className,
  disabled,
}: {
  label: string;
  options: ReadonlyArray<SegOption<T>>;
  /** The selected option, or null when none matches. */
  value: T | null;
  onChange(id: T): void;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn('lab-seg', className)}>
      {options.map((o) => (
        <button
          key={String(o.id)}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          title={o.title}
          aria-label={o.title}
          data-testid={o.testId}
          disabled={disabled}
          onClick={() => onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({
  checked,
  onChange,
  children,
  testId,
  title,
}: {
  checked: boolean;
  onChange(v: boolean): void;
  children: ReactNode;
  testId?: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      data-testid={testId}
      title={title}
      onClick={() => onChange(!checked)}
      className="inline-flex min-h-10 items-center gap-2.5 rounded-full pr-1 text-left text-[13.5px] font-semibold text-ink-900"
    >
      <span aria-hidden className="lab-switch" />
      <span>{children}</span>
    </button>
  );
}
