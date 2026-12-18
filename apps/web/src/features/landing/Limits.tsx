import {
  CheckCircle2,
  Cloud,
  Compass,
  FlaskConical,
  Radio,
  ShieldAlert,
  Users,
} from 'lucide-react';
import { LinkArrow } from '../../components/Button';
import { GITHUB_URL } from '../../components/Footer';
import { Reveal } from '../../components/Reveal';
import { Section, SectionTitle } from '../../components/Section';

const LIMITS = [
  {
    icon: ShieldAlert,
    tone: 'text-critical bg-critical/10',
    title: 'It is a driver aid',
    limit: 'A warning can be late, wrong or missed. It is not a certified safety system.',
    handle: 'It never replaces careful driving, and every alert explains itself.',
  },
  {
    icon: Radio,
    tone: 'text-brand-600 bg-brand-500/10',
    title: 'It needs a network',
    limit: 'Warnings travel over mobile data.',
    handle: 'Safe speed is computed on the phone, so it still works in a dead zone.',
  },
  {
    icon: Users,
    tone: 'text-lav-500 bg-lav-500/10',
    title: 'It needs other phones',
    limit: 'A queue is only reported if a vehicle with the app is in it.',
    handle: 'Value grows with adoption; the Fog Lab lets you explore the curve.',
  },
  {
    icon: Compass,
    tone: 'text-teal-500 bg-teal-500/10',
    title: 'GPS is approximate',
    limit: 'Phone GPS is good to roughly 5 to 10 m.',
    handle: 'Alert margins include GPS error and alert delay.',
  },
  {
    icon: Cloud,
    tone: 'text-warning bg-warning/10',
    title: 'Fog is estimated',
    limit: 'Visibility comes from stations, a model and driver reports, not a sensor per car.',
    handle: 'Drivers can report dense fog, and the source is always shown.',
  },
  {
    icon: FlaskConical,
    tone: 'text-safe bg-safe/10',
    title: 'Demo data is labelled',
    limit: 'The scripted drive, Ghost Fleet and Fog Lab are simulations.',
    handle: 'Every such view carries a DEMO or SIMULATED badge.',
  },
] as const;

export function Limits() {
  return (
    <Section id="limits" index={5} label="Honest limits" tint="sky" labelledBy="limits-title">
      <Reveal>
        <SectionTitle id="limits-title">
          What it can&apos;t do. <span className="text-ink-400">And what we do about it.</span>
        </SectionTitle>
      </Reveal>
      <ul className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {LIMITS.map((l, i) => {
          const Icon = l.icon;
          return (
            <li key={l.title}>
              <Reveal delay={(i % 3) * 0.07} className="h-full">
                <div className="glass group flex h-full flex-col rounded-[20px] p-6 transition-[transform,box-shadow] duration-300 hover:-translate-y-1.5 hover:shadow-[0_30px_60px_-24px_rgb(14_118_255/0.4)]">
                  <span
                    className={`inline-flex size-12 items-center justify-center rounded-[14px] ${l.tone} transition-transform duration-300 group-hover:scale-110 group-hover:-rotate-3`}
                  >
                    <Icon className="size-6" aria-hidden />
                  </span>
                  <p className="mt-5 text-[21px] font-semibold tracking-tight text-ink-900">
                    {l.title}
                  </p>
                  <p className="mt-2 text-[15px] leading-relaxed text-ink-600">{l.limit}</p>
                  <p className="mt-auto flex items-start gap-2 border-t border-ink-400/15 pt-4 text-[14px] leading-snug text-ink-800">
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-safe" aria-hidden />
                    {l.handle}
                  </p>
                </div>
              </Reveal>
            </li>
          );
        })}
      </ul>
      <Reveal className="mt-14 flex flex-wrap items-center gap-x-8 gap-y-4">
        <LinkArrow to="/lab">Fog Lab</LinkArrow>
        <LinkArrow to="/control">Control Room</LinkArrow>
        <LinkArrow href={GITHUB_URL} external>
          GitHub
        </LinkArrow>
      </Reveal>
    </Section>
  );
}
