import type { ReactNode } from 'react';

/** Id of the `<main>` landmark: skip-link target and route-change focus fallback. */
export const MAIN_ID = 'main';

/** Main content region: constrains width and applies the page gutter. */
export function ContentContainer({ children }: { children: ReactNode }) {
  return (
    <main
      id={MAIN_ID}
      tabIndex={-1}
      className="mx-auto w-full max-w-(--content-max) flex-1 px-(--gutter) py-12 outline-none md:py-16"
    >
      {children}
    </main>
  );
}
