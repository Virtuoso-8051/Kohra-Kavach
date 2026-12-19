import { Suspense, lazy } from 'react';
import { Reveal } from '../../components/Reveal';
import { Section, SectionTitle } from '../../components/Section';

/** The explainer film brings three.js with it, so it loads after the page above has painted. */
const ExplainerFilm = lazy(() => import('../film/ExplainerFilm'));

/**
 * The one simulation on the page: the 45 second film (with sound) that shows the pile-up, then the
 * same fog with Kohra Kavach and how the warning travels through AWS.
 */
export function FilmSection() {
  return (
    <Section id="story" index={2} label="How it works" tint="sky" labelledBy="story-title">
      <Reveal>
        <SectionTitle id="story-title" className="text-[clamp(2rem,3.8vw,3.2rem)]">
          The same fog, twice. <span className="text-ink-400">Once with Kohra Kavach.</span>
        </SectionTitle>
      </Reveal>
      {/* No backdrop-filter here: it would trap the film's full-window cinema mode inside this box. */}
      <div
        className="-mx-2 mt-8 rounded-[22px] bg-white/60 p-2 shadow-[0_1px_0_rgb(255_255_255/0.95)_inset,0_24px_60px_-24px_rgb(14_118_255/0.45),0_0_0_1px_rgb(14_118_255/0.12),0_0_46px_rgb(14_118_255/0.14)] sm:mx-0 sm:mt-10 sm:p-3"
        data-testid="hero-scene"
      >
        <Suspense
          fallback={<div className="aspect-video animate-pulse rounded-[16px] bg-[#d5dde6]" />}
        >
          <ExplainerFilm />
        </Suspense>
      </div>
    </Section>
  );
}
