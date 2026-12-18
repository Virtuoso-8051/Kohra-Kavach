import { LinkArrow } from '../../components/Button';
import { Reveal } from '../../components/Reveal';
import { Section, SectionTitle } from '../../components/Section';
import { Stat } from '../../components/Stat';

/**
 * Sourced figures. MoRTH: Road Accidents in India 2022 (fog/mist deaths). Mathura: pile-up on the
 * Yamuna Expressway on 16 Dec 2025. AIS-230: draft standard, new vehicles from October 2028.
 */
export function Problem() {
  return (
    <Section id="problem" index={1} label="The problem" tint="warm" labelledBy="problem-title">
      <Reveal>
        <SectionTitle id="problem-title">
          Fog hides the stopped car.{' '}
          <span className="text-ink-400">Nothing tells the driver behind.</span>
        </SectionTitle>
      </Reveal>
      <div className="mt-14 grid gap-5 md:grid-cols-3">
        <Reveal className="h-full">
          <Stat
            value={14583}
            label="people died in road crashes in fog or mist in India in 2022."
            source="MoRTH, Road Accidents in India 2022"
          />
        </Reveal>
        <Reveal delay={0.08} className="h-full">
          <Stat
            value={13}
            label="people died in the Yamuna Expressway pile-up near Mathura on 16 December 2025."
            source="News reports, 16 Dec 2025"
          />
        </Reveal>
        <Reveal delay={0.16} className="h-full">
          <Stat
            value={2028}
            format={(n) => String(Math.round(n))}
            prefix="Oct "
            label="is when the draft AIS-230 would start to cover new vehicles. Millions already on the road are left out."
            source="Draft AIS-230"
          />
        </Reveal>
      </div>
      <Reveal className="mt-14">
        <LinkArrow to="/drive">See how Kohra Kavach closes the gap</LinkArrow>
      </Reveal>
    </Section>
  );
}
