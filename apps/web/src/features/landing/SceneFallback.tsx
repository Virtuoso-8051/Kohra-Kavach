/** Shown instead of a 3D scene when WebGL is unavailable: still communicates the idea. */
export function SceneFallback({ text }: { text: string }) {
  return (
    <div
      className="absolute inset-0 flex items-end bg-[linear-gradient(180deg,#c9d8ee,#9fb4d6)] p-5"
      data-testid="scene-fallback"
    >
      <p className="glass max-w-md rounded-[10px] p-4 text-[15px] text-ink-800">{text}</p>
    </div>
  );
}
