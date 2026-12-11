import { StrictMode } from 'react';
import { createRoot, hydrateRoot, type RootOptions } from 'react-dom/client';
import type { DataRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';

/**
 * Starts the client app. Content routes are prerendered at build time (`scripts/prerender.mjs`)
 * and are hydrated; the plain SPA shell (unknown routes) has an empty container and is rendered
 * from scratch. The tree must match `entry-server.tsx` for hydration to succeed.
 */
export function mount(container: HTMLElement, router: DataRouter, options?: RootOptions) {
  const app = (
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>
  );
  // A prerendered page arrives with markup in the container; the SPA shell arrives empty.
  if (container.firstElementChild) return hydrateRoot(container, app, options);
  const root = createRoot(container, options);
  root.render(app);
  return root;
}
