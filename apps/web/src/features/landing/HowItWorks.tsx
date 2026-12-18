import { Radio, Smartphone, Volume2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Reveal } from '../../components/Reveal';
import { Section, SectionTitle } from '../../components/Section';
import { cn } from '../../lib/cn';
import { usePrefersReducedMotion } from '../../lib/hooks';

const STEPS = [
  {
    icon: Smartphone,
    title: 'Detect',
    body: 'A phone in the lead vehicle notices it has stopped hard in fog, from GPS speed and the motion sensor.',
  },
  {
    icon: Radio,
    title: 'Broadcast',
    body: 'It publishes a hazard report straight to AWS IoT Core. The fast path has no server in the middle.',
  },
  {
    icon: Volume2,
    title: 'Warn',
    body: 'Phones behind, on the same carriageway, hear a Hindi or English warning with a distance countdown.',
  },
] as const;

const STEP_MS = 2600;

export function HowItWorks() {
  const reduce = usePrefersReducedMotion();
  const [step, setStep] = useState(reduce ? 3 : 1);
  const [auto, setAuto] = useState(!reduce);

  useEffect(() => {
    if (!auto) return;
    const id = window.setInterval(() => setStep((s) => (s % 3) + 1), STEP_MS);
    return () => window.clearInterval(id);
  }, [auto]);

  return (
    <Section id="how" index={2} label="How it works" labelledBy="how-title">
      <Reveal>
        <SectionTitle id="how-title">
          A wave of warning that{' '}
          <span className="text-ink-400">travels faster than the queue.</span>
        </SectionTitle>
      </Reveal>
      <Reveal className="mt-14">
        <WaveScene step={step} />
      </Reveal>
      <ol className="mt-10 grid gap-4 md:grid-cols-3" aria-label="Three steps">
        {STEPS.map((s, i) => {
          const n = i + 1;
          const active = step === n;
          const Icon = s.icon;
          return (
            <li key={s.title}>
              <button
                type="button"
                aria-pressed={active}
                data-testid={`how-step-${n}`}
                onClick={() => {
                  setAuto(false);
                  setStep(n);
                }}
                className={cn(
                  'h-full w-full rounded-[6px] border p-6 text-left transition-[background-color,border-color,box-shadow] duration-300',
                  active
                    ? 'border-ink-900 bg-white shadow-[var(--shadow-card)]'
                    : 'border-mist-200 bg-mist-50 hover:border-mist-300',
                )}
              >
                <span className="flex items-center justify-between">
                  <span className="label-caps tabular text-ink-400">
                    {String(n).padStart(2, '0')}
                  </span>
                  <Icon
                    className={cn(
                      'size-6 transition-colors',
                      active ? 'text-brand-500' : 'text-ink-400',
                    )}
                    aria-hidden
                  />
                </span>
                <span className="mt-6 block text-[26px] font-medium tracking-tight text-ink-900">
                  {s.title}
                </span>
                <span className="mt-2 block text-[16px] leading-relaxed text-ink-600">
                  {s.body}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <p className="mt-6 text-[14px] text-ink-400">
        Illustration. A server in AWS also fuses many reports to confirm the hazard and refine the
        queue position, but the first warning never waits for it.
      </p>
    </Section>
  );
}

/** Side view of the carriageway: the stopped vehicle (right) and followers; the wave runs upstream (left). */
function WaveScene({ step }: { step: number }) {
  const followers = [
    { x: 150, delay: 0.9 },
    { x: 340, delay: 0.6 },
    { x: 530, delay: 0.3 },
  ];
  const waveX = step === 1 ? 800 : step === 2 ? 560 : 60;
  const waveOpacity = step === 1 ? 0 : 1;
  return (
    <div
      className="overflow-hidden rounded-[6px] border border-mist-200 bg-white shadow-[var(--shadow-card)]"
      data-step={step}
    >
      <svg
        viewBox="0 0 960 250"
        className="block w-full"
        role="img"
        aria-label={`Step ${step} of 3: ${STEPS[step - 1]!.title}`}
      >
        <defs>
          <linearGradient id="hw-wave" x1="1" y1="0" x2="0" y2="0">
            <stop offset="0" stopColor="#0e76ff" stopOpacity="0.55" />
            <stop offset="1" stopColor="#0e76ff" stopOpacity="0" />
          </linearGradient>
        </defs>
        <rect width="960" height="250" fill="#f7f7f5" />
        {/* Cloud node */}
        <g transform="translate(470 34)">
          <rect
            x="-72"
            y="-18"
            width="144"
            height="36"
            rx="3"
            fill={step === 2 ? '#0a1f44' : '#ffffff'}
            stroke="#0a1f44"
            style={{ transition: 'fill 400ms' }}
          />
          <text
            textAnchor="middle"
            y="5"
            fontSize="13"
            fontWeight="600"
            fill={step === 2 ? '#ffffff' : '#0a1f44'}
            style={{ transition: 'fill 400ms' }}
          >
            AWS IoT Core
          </text>
        </g>
        <path
          d="M850 150 L470 54"
          stroke="#0e76ff"
          strokeWidth="2"
          strokeDasharray="6 6"
          fill="none"
          style={{ opacity: step === 2 ? 1 : 0.15, transition: 'opacity 400ms' }}
        />
        {followers.map((f) => (
          <path
            key={f.x}
            d={`M470 54 L${f.x + 40} 128`}
            stroke="#0e76ff"
            strokeWidth="2"
            strokeDasharray="6 6"
            fill="none"
            style={{
              opacity: step === 3 ? 1 : 0.12,
              transition: `opacity 400ms ${f.delay * 0.5}s`,
            }}
          />
        ))}
        {/* Road */}
        <rect x="0" y="130" width="960" height="84" fill="#e1e5e9" />
        <line
          x1="0"
          y1="172"
          x2="960"
          y2="172"
          stroke="#ffffff"
          strokeWidth="3"
          strokeDasharray="26 22"
        />
        {/* Wave */}
        <rect
          x="0"
          y="118"
          width="190"
          height="108"
          fill="url(#hw-wave)"
          style={{
            transform: `translateX(${waveX}px)`,
            opacity: waveOpacity,
            transition: `transform ${step === 1 ? 0 : 2200}ms cubic-bezier(0.22,1,0.36,1), opacity 300ms`,
          }}
        />
        {/* Followers */}
        {followers.map((f) => {
          const warned = step === 3;
          return (
            <g key={f.x} transform={`translate(${f.x} 140)`}>
              <rect
                width="80"
                height="34"
                rx="6"
                fill={warned ? '#f08c00' : '#4b5563'}
                style={{ transition: `fill 400ms ${warned ? f.delay : 0}s` }}
              />
              <rect
                x="10"
                y="-8"
                width="46"
                height="14"
                rx="4"
                fill={warned ? '#f08c00' : '#4b5563'}
                style={{ transition: `fill 400ms ${warned ? f.delay : 0}s` }}
              />
              <circle cx="16" cy="38" r="7" fill="#0b0f14" />
              <circle cx="64" cy="38" r="7" fill="#0b0f14" />
              <circle cx="78" cy="14" r="4" fill={warned ? '#fff4d6' : '#c9d1da'} />
            </g>
          );
        })}
        {/* Stopped lead vehicle */}
        <g transform="translate(820 140)">
          <rect width="80" height="34" rx="6" fill="#0b0f14" />
          <rect x="10" y="-8" width="46" height="14" rx="4" fill="#0b0f14" />
          <circle cx="16" cy="38" r="7" fill="#4b5563" />
          <circle cx="64" cy="38" r="7" fill="#4b5563" />
          <circle
            cx="4"
            cy="14"
            r="5"
            fill="#e5484d"
            className={step === 1 ? 'kk-lamp-pulse' : undefined}
          />
          {step === 1 && <circle cx="4" cy="14" r="14" fill="#e5484d" opacity="0.25" />}
        </g>
        <text
          x="860"
          y="112"
          textAnchor="middle"
          fontSize="12"
          fontWeight="600"
          fill="#e5484d"
          opacity={step === 1 ? 1 : 0.35}
          style={{ transition: 'opacity 400ms' }}
        >
          STOPPED IN FOG
        </text>
        {step === 3 && (
          <text x="70" y="112" fontSize="12" fontWeight="600" fill="#b45f00">
            WARNING ON EVERY PHONE BEHIND
          </text>
        )}
        <text x="940" y="240" textAnchor="end" fontSize="11" fill="#8a94a3">
          direction of travel →
        </text>
      </svg>
    </div>
  );
}
