import { ComingSoon } from '../components/ComingSoon';
import { useDocumentTitle } from '../lib/hooks';

export function ControlPage() {
  useDocumentTitle('Control Room · Kohra Kavach');
  return (
    <ComingSoon
      eyebrow="Control Room"
      title="Watch a whole corridor, live."
      description="A satellite map of the real road with 3D vehicles, pulsing hazards and the warning wave travelling upstream, plus incidents and a latency histogram."
      bullets={[
        'Amazon Location satellite imagery with a light-map toggle',
        'Alert wavefront and flow-speed strip on the real carriageway',
        'Incident panel with Acknowledge, latency histogram',
        'Scenario launcher: Run Ghost Fleet',
      ]}
      nextTo="/drive"
      nextLabel="Try Drive mode"
    />
  );
}

export function LabPage() {
  useDocumentTitle('Fog Lab · Kohra Kavach');
  return (
    <ComingSoon
      eyebrow="Fog Lab"
      title="The same fog, twice. Once with Kohra Kavach."
      description="A split-screen 3D traffic simulation on one random seed: without and with the warning, with sliders for visibility, density, adoption and latency, and a Monte Carlo run on AWS."
      bullets={[
        'Left: without Kohra Kavach. Right: with it',
        'Sliders for visibility, traffic density, adoption and alert latency',
        'Collision counters, same seed on both sides',
        'Monte Carlo on AWS with confidence intervals (SIMULATED)',
      ]}
      nextTo="/drive"
      nextLabel="Try Drive mode"
    />
  );
}

export function ReplayPage() {
  useDocumentTitle('Replay · Kohra Kavach');
  return (
    <ComingSoon
      eyebrow="Replay"
      title="Record once, replay forever."
      description="The real camera video next to the recorded drive on the satellite map, aligned by the clapperboard flash, so every alert can be checked against what the driver saw."
      bullets={[
        'Side-by-side video and map, synchronised',
        'Every GPS fix, message, alert and voice cue from the flight recorder',
        'Scrub through the drive and jump to each alert',
        'Replay a recording through the pipeline after a fix',
      ]}
      nextTo="/diag"
      nextLabel="Open diagnostics"
    />
  );
}
