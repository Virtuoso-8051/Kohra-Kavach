import { Component, Suspense, type ReactNode } from 'react';
import { SceneFallback } from './SceneFallback';

/** Keeps the page alive when a 3D chunk fails to load (offline) or WebGL throws: shows the fallback. */
export class SceneBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override componentDidCatch(error: unknown): void {
    console.warn('[scene] 3D scene unavailable', error);
  }
  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** Lazy 3D content with a loading pulse, and a text fallback if the chunk or WebGL fails. */
export function SceneSlot({ children, text }: { children: ReactNode; text: string }) {
  return (
    <SceneBoundary fallback={<SceneFallback text={text} />}>
      <Suspense fallback={<div className="absolute inset-0 animate-pulse bg-[#c9d8ee]" />}>
        {children}
      </Suspense>
    </SceneBoundary>
  );
}
