/**
 * Turn-by-turn banner during a journey with a route: the next manoeuvre (big arrow and distance),
 * the instruction, and the distance and time left. Rerouting and arrival are shown in place.
 */
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CornerUpLeft,
  Flag,
  Loader2,
  RotateCcw,
  RotateCw,
  type LucideIcon,
} from 'lucide-react';
import { distanceParts } from '../../../lib/format';
import type { Lang } from '../../../lib/i18n';
import { ds, type DriveMsg } from '../strings';
import type { StepKind } from './locationApi';
import { useNavStore } from './navStore';
import { formatEta } from './WhereTo';

const ICON: Record<StepKind, LucideIcon> = {
  depart: ArrowUp,
  arrive: Flag,
  left: ArrowLeft,
  right: ArrowRight,
  straight: ArrowUp,
  uturn: CornerUpLeft,
  roundabout: RotateCw,
  ramp: ArrowUp,
  other: ArrowUp,
};

const SHORT: Record<StepKind, DriveMsg> = {
  depart: 'turnStraight',
  arrive: 'turnArrive',
  left: 'turnLeft',
  right: 'turnRight',
  straight: 'turnStraight',
  uturn: 'turnUturn',
  roundabout: 'turnRoundabout',
  ramp: 'turnRamp',
  other: 'turnStraight',
};

export function NextTurn({ lang }: { lang: Lang }) {
  const route = useNavStore((s) => s.route);
  const p = useNavStore((s) => s.progress);
  const rerouting = useNavStore((s) => s.rerouting);
  if (!route || !p) return null;

  if (p.arrived)
    return (
      <div
        className="kk-glass flex items-center gap-3 rounded-[18px] px-3 py-2"
        data-testid="nav-next"
        data-kind="arrived"
      >
        <Flag className="size-8 shrink-0" aria-hidden />
        <p className="text-[20px] font-bold">{ds(lang, 'arrived')}</p>
      </div>
    );

  const kind: StepKind = p.next?.kind ?? 'straight';
  const Icon = rerouting ? RotateCcw : ICON[kind];
  const d = p.toNextM !== null ? distanceParts(p.toNextM) : null;
  const left = distanceParts(p.remainingM);
  // English: the service's own instruction (has road names); Hindi: our short phrase.
  const text = lang === 'en' && p.next?.instruction ? p.next.instruction : ds(lang, SHORT[kind]);
  return (
    <div
      className="kk-glass flex items-center gap-3 rounded-[18px] px-3 py-2"
      data-testid="nav-next"
      data-kind={kind}
      data-to-next={p.toNextM !== null ? Math.round(p.toNextM) : ''}
      data-off-route={Math.round(p.offRouteM)}
    >
      <span className="inline-flex size-14 shrink-0 flex-col items-center justify-center rounded-[14px] bg-[#2f6fed] text-white">
        {rerouting ? (
          <Loader2 className="size-7 animate-spin" aria-hidden />
        ) : (
          <Icon className="size-8" strokeWidth={2.6} aria-hidden />
        )}
      </span>
      <div className="min-w-0 flex-1 leading-tight">
        <p className="text-[clamp(22px,3.4svh,28px)] font-bold tabular-nums">
          {rerouting ? ds(lang, 'rerouting') : d ? `${d.value} ${d.unit}` : ''}
        </p>
        <p className="line-clamp-2 text-[15px] font-semibold">{rerouting ? '' : text}</p>
        <p className="text-[13px] text-d-muted tabular-nums" data-testid="nav-left">
          {`${left.value} ${left.unit} · ${formatEta(lang, p.remainingS)}`}
        </p>
      </div>
    </div>
  );
}
