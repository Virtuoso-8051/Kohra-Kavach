/** Loud clapperboard beep with Web Audio (no file needed). Call from a tap. */
let ctx: AudioContext | null = null;

export function beep(durationMs = 300, frequencyHz = 2000): void {
  try {
    const AC =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    ctx ??= new AC();
    if (ctx.state === 'suspended') void ctx.resume();
    const t0 = ctx.currentTime;
    const d = durationMs / 1000;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = frequencyHz;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(0.9, t0 + 0.005);
    gain.gain.setValueAtTime(0.9, t0 + d);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.02);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + d + 0.03);
  } catch {
    /* audio unavailable: the flash still marks the frame */
  }
}

/** Create / resume the audio context inside a tap so later warning beeps can sound. */
export function primeBeep(): void {
  try {
    const AC =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    ctx ??= new AC();
    if (ctx.state === 'suspended') void ctx.resume();
  } catch {
    /* audio unavailable */
  }
}
