import { Canvas } from '@react-three/fiber';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '../../../lib/cn';

let webglOk: boolean | null = null;

/**
 * Whether WebGL can be used. Probed once and remembered, and the probe context is released at once:
 * browsers allow only a handful of live WebGL contexts and drop the oldest one beyond that.
 */
export function webglAvailable(): boolean {
  if (webglOk !== null) return webglOk;
  try {
    const c = document.createElement('canvas');
    const gl = (c.getContext('webgl2') ?? c.getContext('webgl')) as WebGLRenderingContext | null;
    webglOk = !!gl;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    webglOk = false;
  }
  return webglOk;
}

/**
 * A canvas that only mounts when it is near the viewport and stops rendering while off screen
 * (one animation loop at a time keeps 60 fps). `frozen` renders a single still frame (reduced motion).
 */
export function LazyCanvas({
  children,
  className,
  camera,
  lite,
  frozen = false,
  fallback,
  label,
}: {
  children: ReactNode;
  className?: string;
  camera: { position: [number, number, number]; fov: number };
  lite: boolean;
  frozen?: boolean;
  fallback?: ReactNode;
  label: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [onScreen, setOnScreen] = useState(false);
  const [gl] = useState(() => typeof document === 'undefined' || webglAvailable());

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          setOnScreen(e.isIntersecting);
          if (e.isIntersecting) setNear(true);
        }
      },
      { rootMargin: '200px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div ref={host} className={cn(className)} role="img" aria-label={label} data-webgl={gl}>
      {gl && near ? (
        <Canvas
          dpr={lite ? 1 : [1, 1.75]}
          camera={camera}
          frameloop={frozen ? 'demand' : onScreen ? 'always' : 'never'}
          gl={{ antialias: !lite, powerPreference: 'high-performance' }}
          style={{ position: 'absolute', inset: 0 }}
        >
          {children}
        </Canvas>
      ) : (
        !gl && fallback
      )}
    </div>
  );
}
