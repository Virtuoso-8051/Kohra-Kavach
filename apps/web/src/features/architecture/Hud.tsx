import { useEffect, useRef, type CSSProperties } from 'react';
import {
  LAYER_COLOR,
  NODE_BY_ID,
  SERVICES,
  SERVICE_COUNT_TEXT,
  STEPS,
  nodesOfService,
  type ArchNode,
  type ServiceId,
} from './graph';
import { TIMELINE } from './playback';
import type { ArchClock } from './usePlayer';

const SERVICE_NAME = new Map(SERVICES.map((s) => [s.id, s.name]));

/**
 * The panel next to the board. It shows, in this order: the tile under the pointer, the service
 * chip under the pointer, the current step of the walk-through, the pinned tile, or a short guide.
 */
export function Hud({
  hoverId,
  serviceId,
  selectedId,
  stepIndex,
  clock,
}: {
  hoverId: string | null;
  serviceId: ServiceId | null;
  selectedId: string | null;
  stepIndex: number;
  clock: ArchClock;
}) {
  const node = hoverId ? NODE_BY_ID.get(hoverId) : undefined;
  const pinned = selectedId ? NODE_BY_ID.get(selectedId) : undefined;
  const step = stepIndex >= 0 ? STEPS[stepIndex] : undefined;
  return (
    <div aria-live="polite" data-testid="aws-detail" className="contents">
      {node ? (
        <NodeDetail node={node} />
      ) : serviceId ? (
        <ServiceDetail id={serviceId} />
      ) : step ? (
        <>
          <p className="arch-hud__kicker">
            <i />
            Step {stepIndex + 1} of {STEPS.length}
          </p>
          <p className="arch-hud__title">{step.title}</p>
          <p className="arch-hud__body">{step.caption}</p>
          {step.metric && (
            <p className="arch-hud__metric">
              <strong>{step.metric.value}</strong>
              <span>{step.metric.label}</span>
            </p>
          )}
          <StepProgress clock={clock} stepIndex={stepIndex} />
        </>
      ) : pinned ? (
        <NodeDetail node={pinned} />
      ) : (
        <>
          <p className="arch-hud__kicker">
            <i />
            How to read it
          </p>
          <p className="arch-hud__title">
            One stop, followed through {SERVICE_COUNT_TEXT.toLowerCase()} services
          </p>
          <p className="arch-hud__body">
            Dark tiles are people and devices. Light tiles are AWS resources that are deployed right
            now. Dots show the direction of the data. Blue is the warning itself, amber the
            officer's side, violet data and simulations, teal the platform.
          </p>
          <p className="arch-hud__why">
            <b>Try it</b>
            Press “Play the flow”, or point at any tile to see what it does here and why it was
            chosen.
          </p>
        </>
      )}
    </div>
  );
}

export function NodeDetail({ node }: { node: ArchNode }) {
  const kicker =
    node.kind === 'aws'
      ? SERVICE_NAME.get(node.service!)
      : node.kind === 'device'
        ? `People and devices · ${node.kicker}`
        : 'Outside AWS';
  return (
    <div style={{ '--c': LAYER_COLOR[node.layer] } as CSSProperties} className="contents">
      <p className="arch-hud__kicker">
        <i />
        {kicker}
      </p>
      <p className="arch-hud__title">{node.name}</p>
      <p className="arch-hud__body">{node.does}</p>
      <div className="arch-hud__io">
        <div>
          <b>In</b>
          <ul>
            {node.inputs.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
        <div>
          <b>Out</b>
          <ul>
            {node.outputs.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
      </div>
      <p className="arch-hud__why">
        <b>Why this</b>
        {node.why}
        {node.outsideCode ? ` ${node.outsideCode}` : ''}
      </p>
    </div>
  );
}

function ServiceDetail({ id }: { id: ServiceId }) {
  const svc = SERVICES.find((s) => s.id === id)!;
  const tiles = nodesOfService(id);
  return (
    <>
      <p className="arch-hud__kicker">
        <i />
        What it does here
      </p>
      <p className="arch-hud__title">{svc.name}</p>
      <p className="arch-hud__body">{svc.job}</p>
      <p className="arch-hud__why">
        <b>On the board</b>
        {tiles.map((t) => t.name).join(' · ')}
      </p>
    </>
  );
}

/** Thin bar that fills while a step is on screen. */
function StepProgress({ clock, stepIndex }: { clock: ArchClock; stepIndex: number }) {
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    const update = () => {
      const t = clock.play;
      const el = bar.current;
      if (!el || t === null) return;
      const k = (t - TIMELINE.starts[stepIndex]!) / STEPS[stepIndex]!.dwellS;
      el.style.width = `${Math.max(0, Math.min(1, k)) * 100}%`;
    };
    clock.listeners.add(update);
    update();
    return () => {
      clock.listeners.delete(update);
    };
  }, [clock, stepIndex]);
  return (
    <span className="arch-hud__progress" aria-hidden>
      <i ref={bar} />
    </span>
  );
}
