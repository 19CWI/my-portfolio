import type { ReactNode } from 'react';

/** Main content region: constrains width and applies the page gutter. */
export function ContentContainer({ children }: { children: ReactNode }) {
  return (
    <main
      id="main"
      tabIndex={-1}
      className="mx-auto w-full max-w-(--content-max) flex-1 px-(--gutter) py-10 outline-none"
    >
      {children}
    </main>
  );
}
