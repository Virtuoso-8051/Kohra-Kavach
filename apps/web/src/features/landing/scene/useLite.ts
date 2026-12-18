import { useEffect, useState } from 'react';

const query = () => window.innerWidth < 820 || matchMedia('(pointer: coarse)').matches;

/** True on phones and small tablets: scenes use fewer vehicles, no antialiasing and 1x pixel ratio. */
export function useLite(): boolean {
  const [lite, setLite] = useState(() => typeof window !== 'undefined' && query());
  useEffect(() => {
    const on = () => setLite(query());
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return lite;
}
