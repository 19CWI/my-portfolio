/**
 * Reveal-on-scroll for page sections (styles in `index.css`, `[data-reveal]`).
 *
 * Browser-only: call from a ref callback or effect. Elements that are already on screen when they
 * mount are never hidden (no flash of prerendered content); only those starting below the fold get
 * `data-reveal="pending"` and fade in when they scroll into view. Skipped entirely when the visitor
 * prefers reduced motion or IntersectionObserver is unavailable.
 */
let observer: IntersectionObserver | null = null;
const noop = () => {};

function getObserver(): IntersectionObserver {
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        (entry.target as HTMLElement).dataset.reveal = 'shown';
        observer?.unobserve(entry.target);
      }
    },
    { rootMargin: '0px 0px -10% 0px' },
  );
  return observer;
}

export function revealOnScroll(element: HTMLElement): () => void {
  if (typeof IntersectionObserver === 'undefined') return noop;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return noop;
  if (element.getBoundingClientRect().top < window.innerHeight) return noop;

  element.dataset.reveal = 'pending';
  const io = getObserver();
  io.observe(element);
  return () => {
    io.unobserve(element);
    delete element.dataset.reveal;
  };
}
