import { CONFIG } from '../config';

export type ResizeListener = (width: number, height: number) => void;

export function onDebouncedResize(
  listener: ResizeListener,
  delayMs: number = CONFIG.resize.debounceMs,
): () => void {
  let timerId: number | null = null;

  const handleResize = (): void => {
    if (timerId !== null) {
      window.clearTimeout(timerId);
    }
    timerId = window.setTimeout(() => {
      timerId = null;
      listener(window.innerWidth, window.innerHeight);
    }, delayMs);
  };

  window.addEventListener('resize', handleResize, { passive: true });

  return () => {
    window.removeEventListener('resize', handleResize);
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  };
}
