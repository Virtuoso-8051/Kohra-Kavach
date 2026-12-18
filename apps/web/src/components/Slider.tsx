import { useId, type CSSProperties } from 'react';
import { cn } from '../lib/cn';

/** Labelled native range input with a filled track (accessible by keyboard and touch). */
export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  valueText,
  unit,
  fillColor,
  className,
  testId,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  /** Human text for assistive tech, e.g. "60 metres". */
  valueText?: string;
  unit?: string;
  fillColor?: string;
  className?: string;
  testId?: string;
}) {
  const id = useId();
  const fill = ((value - min) / (max - min)) * 100;
  const style = {
    '--fill': `${fill}%`,
    ...(fillColor ? { '--range-fill': fillColor } : {}),
  } as CSSProperties;
  return (
    <div className={cn('w-full', className)}>
      <div className="flex items-baseline justify-between gap-4">
        <label htmlFor={id} className="label-caps text-ink-600">
          {label}
        </label>
        <output htmlFor={id} className="tabular text-[15px] font-medium text-ink-900">
          {value}
          {unit ? ` ${unit}` : ''}
        </output>
      </div>
      <input
        id={id}
        type="range"
        className="kk-range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={style}
        data-testid={testId}
        aria-valuetext={valueText ?? `${value}${unit ? ` ${unit}` : ''}`}
        onChange={(e) => onChange(Number(e.currentTarget.value))}
      />
    </div>
  );
}
