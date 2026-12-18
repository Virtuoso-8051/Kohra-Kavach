import { useDocumentTitle } from '../../lib/hooks';
import { AwsStack } from './AwsStack';
import { Hero } from './Hero';
import { Limits } from './Limits';
import { Problem } from './Problem';
import { SafeSpeed } from './SafeSpeed';
import { Story } from './Story';

export function LandingPage() {
  useDocumentTitle("Kohra Kavach · Invisible brake lights for India's fog highways");
  return (
    <main id="main">
      <Hero />
      <Problem />
      <Story />
      <SafeSpeed />
      <AwsStack />
      <Limits />
    </main>
  );
}
