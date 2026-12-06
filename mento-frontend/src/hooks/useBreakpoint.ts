import { useEffect, useState } from 'react';

export type Breakpoint = 'desktop' | 'tablet' | 'mobile';

const get = (): Breakpoint => {
  const w = window.innerWidth;
  if (w >= 1280) return 'desktop';
  if (w >= 768) return 'tablet';
  return 'mobile';
};

export function useBreakpoint(): Breakpoint {
  const [bp, setBp] = useState<Breakpoint>(get);
  useEffect(() => {
    const on = () => setBp(get());
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return bp;
}
