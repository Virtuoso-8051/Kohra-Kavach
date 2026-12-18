import { Button, LinkArrow } from '../../components/Button';
import { Reveal } from '../../components/Reveal';
import { Section, SectionTitle } from '../../components/Section';
import { GITHUB_URL } from '../../components/Footer';

const LIMITS: ReadonlyArray<{ title: string; body: string }> = [
  {
    title: 'It is a driver aid',
    body: 'A warning can be late, wrong or missed. Kohra Kavach never replaces careful driving and is not a certified safety system.',
  },
  {
    title: 'It needs a network',
    body: 'Warnings travel over mobile data. In a dead zone the safe speed still works, because it is computed on the phone.',
  },
  {
    title: 'It needs other phones',
    body: 'A queue is only reported if a vehicle with the app is in it. Value grows with adoption, which the Fog Lab lets you explore.',
  },
  {
    title: 'GPS is approximate',
    body: 'Phone GPS is good to roughly 5 to 10 m. Alerts include a margin for this and for alert delay.',
  },
  {
    title: 'Fog is estimated',
    body: 'Visibility comes from weather stations, a model and driver reports, not from a visibility sensor on each car.',
  },
  {
    title: 'Demo data is labelled',
    body: 'The demo drive, Ghost Fleet and Fog Lab are simulations. Every such view carries a DEMO or SIMULATED badge.',
  },
];

export function Limits() {
  return (
    <Section id="limits" index={6} label="Honest limits" tone="white" labelledBy="limits-title">
      <Reveal>
        <SectionTitle id="limits-title">
          What it can&apos;t do. <span className="text-ink-400">Said plainly.</span>
        </SectionTitle>
      </Reveal>
      <ul className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {LIMITS.map((l, i) => (
          <li key={l.title}>
            <Reveal delay={(i % 3) * 0.06} className="h-full">
              <div className="h-full rounded-[6px] border border-mist-200 bg-mist-50 p-6">
                <p className="text-[19px] font-medium tracking-tight text-ink-900">{l.title}</p>
                <p className="mt-2 text-[15px] leading-relaxed text-ink-600">{l.body}</p>
              </div>
            </Reveal>
          </li>
        ))}
      </ul>
      <Reveal className="mt-16 flex flex-wrap items-center gap-x-8 gap-y-5">
        <Button to="/drive" size="lg" data-testid="final-cta">
          Try Drive mode
        </Button>
        <LinkArrow to="/lab">Fog Lab</LinkArrow>
        <LinkArrow to="/control">Control Room</LinkArrow>
        <LinkArrow href={GITHUB_URL} external>
          GitHub
        </LinkArrow>
      </Reveal>
    </Section>
  );
}
