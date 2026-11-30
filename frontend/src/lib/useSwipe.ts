import { useRef, type PointerEvent } from 'react';

/** Minimum horizontal travel (px) for a pointer drag to count as a swipe. */
const SWIPE_THRESHOLD = 40;

/**
 * Horizontal swipe detection with Pointer Events (touch, pen and mouse drags).
 * Spread the returned handlers onto the swipeable element and give it `touch-action: pan-y`
 * (`touch-pan-y`) so vertical page scrolling keeps working on touch screens.
 */
export function useSwipe(onSwipeLeft: () => void, onSwipeRight: () => void) {
  const start = useRef<{ id: number; x: number; y: number } | null>(null);

  return {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      start.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      const from = start.current;
      start.current = null;
      if (!from || from.id !== e.pointerId) return;
      const dx = e.clientX - from.x;
      const dy = e.clientY - from.y;
      if (Math.abs(dx) < SWIPE_THRESHOLD || Math.abs(dx) < Math.abs(dy)) return;
      if (dx < 0) onSwipeLeft();
      else onSwipeRight();
    },
    onPointerCancel: () => {
      start.current = null;
    },
  };
}
