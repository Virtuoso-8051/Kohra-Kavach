import { useDocumentTitle } from '../../lib/hooks';
import { AwsStack } from './AwsStack';
import { Hero } from './Hero';
import { Limits } from './Limits';
import { Problem } from './Problem';
import { SafeSpeed } from './SafeSpeed';

export function LandingPage() {
  useDocumentTitle("Kohra Kavach · Invisible brake lights for India's fog highways");
  return (
    <main id="main">
      <Hero />
      <Problem />
      <SafeSpeed />
      <AwsStack />
      <Limits />
    </main>
  );
}
