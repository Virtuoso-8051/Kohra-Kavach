import { useDocumentTitle } from '../../lib/hooks';
import { AwsStack } from './AwsStack';
import { FilmSection } from './FilmSection';
import { Hero } from './Hero';
import { Limits } from './Limits';
import { Problem } from './Problem';

export function LandingPage() {
  useDocumentTitle("Kohra Kavach · Invisible brake lights for India's fog highways");
  return (
    <main id="main">
      <Hero />
      <Problem />
      <FilmSection />
      <AwsStack />
      <Limits />
    </main>
  );
}
