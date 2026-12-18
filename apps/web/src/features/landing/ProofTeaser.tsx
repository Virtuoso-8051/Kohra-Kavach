import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { Reveal } from '../../components/Reveal';
import { Section, SectionTitle } from '../../components/Section';
import { FogLayer } from '../../components/FogLayer';
import { cn } from '../../lib/cn';

export function ProofTeaser() {
  return (
    <Section id="proof" index={4} label="Proof" tone="white" labelledBy="proof-title">
      <Reveal>
        <div className="flex flex-wrap items-center gap-4">
          <SectionTitle id="proof-title">
            The same fog, <span className="text-ink-400">the same seed, twice.</span>
          </SectionTitle>
        </div>
      </Reveal>
      <Reveal className="mt-4 max-w-2xl">
        <p className="text-[18px] leading-relaxed text-ink-600">
          The Fog Lab replays one stretch of expressway with and without Kohra Kavach, and can run
          thousands of crashes on AWS to measure the difference. You choose visibility, traffic
          density, how many cars have the app, and the alert delay.
        </p>
      </Reveal>
      <div className="mt-12 grid gap-5 md:grid-cols-2">
        <Reveal>
          <MiniLab title="Without Kohra Kavach" variant="crash" />
        </Reveal>
        <Reveal delay={0.08}>
          <MiniLab title="With Kohra Kavach" variant="stop" />
        </Reveal>
      </div>
      <Reveal className="mt-10 flex flex-wrap items-center gap-6">
        <Button to="/lab" data-testid="proof-lab">
          Watch the Fog Lab
        </Button>
        <Badge kind="SIMULATED">Illustration of the simulation</Badge>
      </Reveal>
    </Section>
  );
}

function MiniLab({ title, variant }: { title: string; variant: 'crash' | 'stop' }) {
  const crash = variant === 'crash';
  return (
    <figure className="overflow-hidden rounded-[6px] border border-mist-200 bg-white shadow-[var(--shadow-card)]">
      <div className="relative h-56 overflow-hidden bg-gradient-to-b from-haze-blue to-mist-100">
        <FogLayer lamp={false} className="opacity-80" />
        <svg
          viewBox="0 0 600 224"
          className="absolute inset-0 size-full"
          aria-hidden
          preserveAspectRatio="xMidYMid slice"
        >
          <rect x="0" y="120" width="600" height="70" fill="#c9d1da" />
          <line
            x1="0"
            y1="155"
            x2="600"
            y2="155"
            stroke="#f7f7f5"
            strokeWidth="3"
            strokeDasharray="26 22"
          />
          {/* Stopped vehicle (right) */}
          <g transform="translate(470 128)">
            <Car color="#0b0f14" />
            <circle cx="2" cy="14" r="4" fill="#e5484d" className="kk-lamp-pulse" />
          </g>
          {/* Follower */}
          <g
            className={crash ? 'kk-approach-crash' : 'kk-approach-stop'}
            style={{ ['--stop-x' as string]: crash ? '378px' : '290px' }}
          >
            <g transform="translate(30 128)">
              <Car color={crash ? '#4b5563' : '#4b5563'} />
              {!crash && (
                <rect
                  x="-2"
                  y="-2"
                  width="84"
                  height="38"
                  rx="8"
                  fill="none"
                  stroke="#f08c00"
                  strokeWidth="3"
                  className="kk-fade-cycle"
                />
              )}
            </g>
          </g>
          {crash ? (
            <g transform="translate(466 132)">
              <g className="kk-burst">
                <circle r="30" fill="#e5484d" opacity="0.28" />
                <path
                  d="M0-26 6-8 24-14 12 0 28 14 8 10 4 28-4 10-24 16-12 0-26-14-6-8Z"
                  fill="#e5484d"
                />
              </g>
            </g>
          ) : null}
        </svg>
        {!crash && (
          <p className="kk-fade-cycle absolute left-4 top-4 rounded-[4px] bg-warning px-3 py-1.5 text-[13px] font-semibold text-ink-900">
            Warning: slow down
          </p>
        )}
      </div>
      <figcaption className="flex items-center justify-between gap-3 border-t border-mist-200 p-4">
        <span className="text-[16px] font-medium text-ink-900">{title}</span>
        <span className={cn('label-caps', crash ? 'text-critical-strong' : 'text-safe-strong')}>
          {crash ? 'Rear-end crash' : 'Stops with room to spare'}
        </span>
      </figcaption>
    </figure>
  );
}

function Car({ color }: { color: string }) {
  return (
    <>
      <rect width="80" height="34" rx="6" fill={color} />
      <rect x="14" y="-8" width="46" height="14" rx="4" fill={color} />
      <circle cx="16" cy="38" r="7" fill="#1b222c" />
      <circle cx="64" cy="38" r="7" fill="#1b222c" />
    </>
  );
}
