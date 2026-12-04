import { afterEach, describe, expect, it, vi } from 'vitest';

/** The Lambda shares the schema module, so it shares the jitless setting (see @portfolio/shared). */
const ZOD_GLOBAL_CONFIG = '__zod_globalConfig';
const zodConfig = () =>
  (globalThis as unknown as Record<string, { jitless?: boolean } | undefined>)[ZOD_GLOBAL_CONFIG];

describe('shared contact schema in the backend', () => {
  afterEach(() => vi.restoreAllMocks());

  it('validates without Zod probing Function', async () => {
    vi.resetModules();
    const evaluate = vi.spyOn(globalThis, 'Function');
    const { validateContactRequest } = await import('@portfolio/shared');
    expect(zodConfig()?.jitless).toBe(true);
    const result = validateContactRequest({
      name: 'Ada',
      email: 'ada@example.com',
      message: 'A message long enough to pass.',
    });
    expect(result.success).toBe(true);
    expect(evaluate).not.toHaveBeenCalled();
  });
});
