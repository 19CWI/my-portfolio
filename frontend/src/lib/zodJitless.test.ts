import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Zod v4 probes `new Function('')` (allowsEval) the first time it parses an object schema unless
 * `jitless` is set. Under the site's CSP that probe is a reported 'unsafe-eval' violation even
 * though Zod catches the throw. @portfolio/shared sets `z.config({ jitless: true })` before it
 * builds any schema. `z.config()` returns Zod's global config object, `globalThis.__zod_globalConfig`;
 * the apps don't depend on zod directly, so the test reads that object.
 */
const ZOD_GLOBAL_CONFIG = '__zod_globalConfig';
const zodConfig = () =>
  (globalThis as unknown as Record<string, { jitless?: boolean } | undefined>)[ZOD_GLOBAL_CONFIG];

const PAYLOAD = {
  name: 'Ada',
  email: 'ada@example.com',
  subject: 'Hello',
  message: 'A message long enough to pass.',
  website: '',
};

describe('Zod under the CSP', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is jitless once the shared schema module is imported', async () => {
    await import('@portfolio/shared');
    expect(zodConfig()?.jitless).toBe(true);
  });

  it('parses a contact payload without ever calling Function', async () => {
    vi.resetModules();
    // As under a CSP without 'unsafe-eval': any attempt throws, and is recorded.
    const evaluate = vi.spyOn(globalThis, 'Function').mockImplementation(function blocked() {
      throw new EvalError('blocked by CSP');
    });
    const { validateContactRequest } = await import('@portfolio/shared');
    expect(validateContactRequest(PAYLOAD).success).toBe(true);
    expect(validateContactRequest({ ...PAYLOAD, email: 'nope' }).success).toBe(false);
    expect(evaluate).not.toHaveBeenCalled();
  });
});
