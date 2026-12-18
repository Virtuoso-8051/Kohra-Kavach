import { cn } from '../lib/cn';

/**
 * Slow drifting fog: three large blurred radial blobs animated with transforms only (compositor,
 * 60 fps). A warm fog-lamp glow sits low in the layer; decorative, never a UI state.
 * Disabled by the global prefers-reduced-motion rule.
 */
export function FogLayer({ className, lamp = true }: { className?: string; lamp?: boolean }) {
  return (
    <div
      aria-hidden
      className={cn('pointer-events-none absolute inset-0 overflow-hidden', className)}
    >
      <div className="absolute -left-1/4 top-[8%] h-[60%] w-[80%] animate-fog-a rounded-full bg-[radial-gradient(closest-side,rgba(255,255,255,0.85),rgba(255,255,255,0))] will-change-transform" />
      <div className="absolute -right-1/4 top-[30%] h-[55%] w-[85%] animate-fog-b rounded-full bg-[radial-gradient(closest-side,rgba(255,255,255,0.75),rgba(255,255,255,0))] will-change-transform" />
      <div className="absolute left-[10%] top-[58%] h-[50%] w-[90%] animate-fog-c rounded-full bg-[radial-gradient(closest-side,rgba(247,247,245,0.95),rgba(247,247,245,0))] will-change-transform" />
      {lamp && (
        <div className="absolute left-1/2 top-[38%] aspect-square w-[min(60vw,640px)] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[radial-gradient(closest-side,rgba(252,194,2,0.34),rgba(252,194,2,0.12)_55%,rgba(252,194,2,0))]" />
      )}
    </div>
  );
}
