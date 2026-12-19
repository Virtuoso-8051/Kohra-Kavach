import { LocateFixed, MapPinOff } from 'lucide-react';
import type { Lang } from '../../lib/i18n';
import type { LocationProblem } from '../../live/permissions';
import { Sheet } from './Sheet';
import { ds, type DriveMsg } from './strings';

const STEPS: Record<LocationProblem, { head: DriveMsg; steps: DriveMsg[] }> = {
  denied: {
    head: 'permDenied',
    steps: ['permDenied1', 'permDenied2', 'permDenied3', 'permDenied4'],
  },
  off: { head: 'permOff', steps: ['permOff1', 'permOff2'] },
  insecure: { head: 'permInsecure', steps: [] },
  unsupported: { head: 'permUnsupported', steps: [] },
};

/** Shown when the one-tap start cannot get the location: what is wrong and how to fix it. */
export function LocationHelp({
  lang,
  problem,
  onRetry,
  onClose,
}: {
  lang: Lang;
  problem: LocationProblem;
  onRetry: () => void;
  onClose: () => void;
}) {
  const { head, steps } = STEPS[problem];
  return (
    <Sheet
      title={ds(lang, 'permTitle')}
      onClose={onClose}
      testId="location-help"
      footer={
        problem === 'denied' || problem === 'off' ? (
          <button
            type="button"
            onClick={onRetry}
            data-testid="location-retry"
            className="kk-go inline-flex min-h-[64px] w-full items-center justify-center gap-3 rounded-[18px] text-[22px] font-bold"
          >
            <LocateFixed className="size-6" aria-hidden />
            {ds(lang, 'permRetry')}
          </button>
        ) : undefined
      }
    >
      <div lang={lang} data-problem={problem}>
        <p className="flex items-start gap-3 text-[20px] font-bold leading-snug">
          <MapPinOff className="mt-1 size-6 shrink-0 text-d-critical" aria-hidden />
          {ds(lang, head)}
        </p>
        {steps.length > 0 && (
          <ol className="mt-4 flex list-decimal flex-col gap-3 pl-7 text-[18px] leading-snug">
            {steps.map((s) => (
              <li key={s}>{ds(lang, s)}</li>
            ))}
          </ol>
        )}
        <p className="mt-5 text-[15px] leading-snug text-d-muted">{ds(lang, 'permWhy')}</p>
      </div>
    </Sheet>
  );
}
