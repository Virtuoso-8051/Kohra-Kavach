import { useDocumentTitle } from '../../lib/hooks';
import { AwsStack } from './AwsStack';
import { Hero } from './Hero';
import { HowItWorks } from './HowItWorks';
import { Limits } from './Limits';
import { Problem } from './Problem';
import { ProofTeaser } from './ProofTeaser';
import { SafeSpeed } from './SafeSpeed';

export function LandingPage() {
  useDocumentTitle("Kohra Kavach · Invisible brake lights for India's fog highways");
  return (
    <main id="main">
      <Hero />
      <Problem />
      <HowItWorks />
      <SafeSpeed />
      <ProofTeaser />
      <AwsStack />
      <Limits />
    </main>
  );
}
