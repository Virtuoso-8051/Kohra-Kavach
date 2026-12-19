import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import { Fragment, useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import {
  LAYER_COLOR,
  NODE_BY_ID,
  STEPS,
  type ArchNode,
  type FlowStep,
  type LayerId,
} from './graph';
import { NodeDetail } from './Hud';
import { ArchIcon } from './icons';
import type { Player } from './usePlayer';

/** The same system as a vertical flow, in the order a stop travels through it. */
export const MOBILE_GROUPS: ReadonlyArray<{
  id: string;
  label: string;
  layer: LayerId;
  nodes: readonly string[];
}> = [
  {
    id: 'road',
    label: 'A phone feels the stop',
    layer: 'realtime',
    nodes: ['phone-ahead', 'cognito-guests'],
  },
  {
    id: 'fast',
    label: 'Fast path: phone to phones',
    layer: 'realtime',
    nodes: ['iot-core', 'phones-behind'],
  },
  {
    id: 'confirm',
    label: 'The cloud confirms it',
    layer: 'realtime',
    nodes: ['iot-rules', 'fn-fusion', 'dynamodb'],
  },
  {
    id: 'stream',
    label: 'Stream, lake and fog watch',
    layer: 'data',
    nodes: [
      'kinesis',
      'fn-flow',
      'firehose',
      's3-lake',
      'cloudwatch',
      'scheduler',
      'fn-fog',
      'weather',
    ],
  },
  {
    id: 'incident',
    label: 'An incident opens',
    layer: 'officer',
    nodes: ['bus', 'sfn-incident', 'fn-incident', 'sns', 'officer-inbox'],
  },
  {
    id: 'officer',
    label: 'The officer answers',
    layer: 'officer',
    nodes: ['control-room', 'cognito-operators', 'apigw', 'fn-api'],
  },
  {
    id: 'sim',
    label: 'Proven with simulations',
    layer: 'data',
    nodes: ['sfn-montecarlo', 'fn-sim', 's3-assets', 'sfn-scenario', 'fn-fleet'],
  },
  {
    id: 'platform',
    label: 'On every phone, under every tile',
    layer: 'platform',
    nodes: ['amplify', 'polly', 'location', 's3-recordings', 'cdk', 'iam', 'xray', 'budgets'],
  },
];

export function MobileFlow({
  player,
  step,
  layers,
  highlight,
  selectedId,
  onSelect,
  testIds,
  hud,
}: {
  player: Player;
  step: FlowStep | undefined;
  layers: ReadonlySet<LayerId>;
  highlight: ReadonlySet<string>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  testIds?: Record<string, string>;
  hud: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const userMoved = useRef(false);
  const i = player.stepIndex;

  // Bring the first tile of a step into view, but only after the visitor pressed a step button.
  useEffect(() => {
    if (!userMoved.current || !step) return;
    userMoved.current = false;
    const el = root.current?.querySelector<HTMLElement>(`[data-node="${step.nodes[0]}"]`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [step]);

  const move = (to: number) => {
    userMoved.current = true;
    player.goTo(to);
  };

  return (
    <div ref={root} className="arch-m" data-testid="arch-mobile">
      {/* The caption follows the reader down the list while a step is on. */}
      <div className={cn('arch-hud arch-hud--flow !mt-0', step && 'sticky top-[72px] z-10')}>
        {hud}
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            className="arch-step-dot !text-ink-900"
            aria-label="Previous step"
            onClick={() => move(i <= 0 ? 0 : i - 1)}
          >
            <ChevronLeft className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            className="arch-step-dot arch-step-dot--wide !text-ink-900"
            onClick={() =>
              player.playing ? player.pause() : i < 0 ? move(0) : move((i + 1) % STEPS.length)
            }
            data-testid="arch-m-next"
          >
            {player.playing ? (
              <Pause className="size-3.5" aria-hidden />
            ) : (
              <Play className="size-3.5" aria-hidden />
            )}
            {i < 0 ? 'Play the flow' : `Step ${i + 1} of ${STEPS.length}`}
          </button>
          <button
            type="button"
            className="arch-step-dot !text-ink-900"
            aria-label="Next step"
            onClick={() => move(i < 0 ? 0 : (i + 1) % STEPS.length)}
          >
            <ChevronRight className="size-4" aria-hidden />
          </button>
        </div>
      </div>

      <div className="mt-6 space-y-5">
        {MOBILE_GROUPS.map((g) => (
          <div
            key={g.id}
            className="arch-m__group"
            style={{ '--c': LAYER_COLOR[g.layer] } as CSSProperties}
          >
            <p className="label-caps mb-2.5 text-ink-600">{g.label}</p>
            <div className="grid grid-cols-1 gap-2.5 min-[520px]:grid-cols-2">
              {g.nodes.map((id) => {
                const n = NODE_BY_ID.get(id) as ArchNode;
                const on = step ? step.nodes.includes(id) : highlight.has(id) || selectedId === id;
                const off = !n.layers.some((l) => layers.has(l));
                return (
                  <Fragment key={id}>
                    <button
                      type="button"
                      className={cn(
                        'arch-m__tile',
                        n.kind === 'device' && 'arch-m__tile--device',
                        on && 'is-on',
                        ((step && !on) || off) && 'is-dim',
                      )}
                      style={{ '--c': LAYER_COLOR[n.layer] } as CSSProperties}
                      data-node={id}
                      data-testid={testIds?.[id] ?? `node-${id}`}
                      aria-pressed={selectedId === id}
                      onClick={() => onSelect(id)}
                    >
                      <span className="arch-node__icon">
                        <ArchIcon id={n.icon} />
                      </span>
                      <span>
                        <span className="arch-node__kicker">{n.kicker}</span>
                        <span className="arch-node__name">{n.name}</span>
                        <span className="arch-node__job">{n.job}</span>
                      </span>
                    </button>
                    {selectedId === id && (
                      <div
                        className="arch-hud arch-hud--flow !mt-0 min-[520px]:col-span-2"
                        data-testid="arch-m-detail"
                      >
                        <NodeDetail node={n} />
                      </div>
                    )}
                  </Fragment>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
