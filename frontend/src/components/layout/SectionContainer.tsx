import { useCallback, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { revealOnScroll } from '../../lib/reveal';
import { useNavigation } from '../navigation/NavigationProvider';

interface SectionContainerProps {
  /** Anchor id, reachable as <page>#<id>. Must match the section id in `content/pages.ts`. */
  id: string;
  title: string;
  subtitle?: ReactNode;
  className?: string;
  children: ReactNode;
}

/**
 * A titled, anchor-addressable section of a page. Registers itself with the navigation
 * scroll-spy, offsets its scroll position for the sticky nav (`--nav-offset`) and fades in when
 * scrolled into view (client-only, see `lib/reveal.ts`).
 */
export function SectionContainer({
  id,
  title,
  subtitle,
  className,
  children,
}: SectionContainerProps) {
  const { registerSection } = useNavigation();
  const ref = useCallback(
    (el: HTMLElement | null) => {
      if (!el) return;
      const unregister = registerSection(id, el);
      const unreveal = revealOnScroll(el);
      return () => {
        unregister();
        unreveal();
      };
    },
    [id, registerSection],
  );
  const headingId = `${id}-heading`;

  return (
    <section
      id={id}
      ref={ref}
      aria-labelledby={headingId}
      className={cn('scroll-mt-(--nav-offset) py-10 first:pt-0 md:py-12', className)}
    >
      <header className="mb-6">
        <h2 id={headingId} className="text-2xl font-semibold tracking-tight text-fg">
          {title}
        </h2>
        {subtitle && <div className="mt-1.5 text-fg-muted">{subtitle}</div>}
      </header>
      {children}
    </section>
  );
}
