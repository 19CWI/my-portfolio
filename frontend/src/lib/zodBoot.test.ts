import { screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

/**
 * Its own file on purpose: Zod (loaded from node_modules, outside vi.resetModules) caches its
 * `new Function('')` probe the first time any object schema is built, so this must be the first
 * code in the worker to touch Zod. ZodObject reads that probe at construction, and the router
 * imports ContactForm and the shared schemas on every route, so without `jitless` the probe runs
 * at boot on every page (the live Report-Only 'unsafe-eval' violation).
 */
it('boots the app and renders every route without ever calling Function', async () => {
  // As under a CSP without 'unsafe-eval': any attempt throws, and is recorded.
  const evaluate = vi.spyOn(globalThis, 'Function').mockImplementation(function blocked() {
    throw new EvalError('blocked by CSP');
  });
  const { prerenderPaths, render } = await import('../entry-server');
  const { renderRoute } = await import('../test/renderRoute');
  for (const path of prerenderPaths) {
    const { unmount } = renderRoute(path);
    await screen.findByRole('navigation', { name: 'Primary' });
    unmount();
    await render(path);
  }
  expect(evaluate).not.toHaveBeenCalled();
});
