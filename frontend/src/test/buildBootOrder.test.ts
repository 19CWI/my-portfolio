// @vitest-environment node
import { fileURLToPath } from 'node:url';
import { build, type Rollup } from 'vite';
import { describe, expect, it } from 'vitest';
import { bootOrderProblems } from '../lib/analyticsIsolation';

/** Made-up token in the documented shape; never the site's real token. */
const TOKEN = '0123456789abcdef0123456789abcdef';
const BEACON_SRC = 'https://static.cloudflareinsights.com/beacon.min.js';

/**
 * The real production build (vite.config.ts with the analytics plugin) in memory: this is where
 * Vite moves the app's entry into <head> and the plugin injects the beacon before </body>, the
 * order that lets the app capture the document before the beacon's code runs.
 */
async function builtShell(): Promise<string> {
  const previous = process.env.VITE_CF_ANALYTICS_TOKEN;
  process.env.VITE_CF_ANALYTICS_TOKEN = TOKEN;
  try {
    const result = await build({
      configFile: fileURLToPath(new URL('../../vite.config.ts', import.meta.url)),
      mode: 'production',
      logLevel: 'silent',
      build: { write: false },
    });
    const outputs = (Array.isArray(result) ? result : [result]) as Rollup.RollupOutput[];
    const html = outputs
      .flatMap(({ output }) => output)
      .find((file) => file.type === 'asset' && file.fileName === 'index.html');
    if (html?.type !== 'asset') throw new Error('the build emitted no index.html');
    return String(html.source);
  } finally {
    if (previous === undefined) delete process.env.VITE_CF_ANALYTICS_TOKEN;
    else process.env.VITE_CF_ANALYTICS_TOKEN = previous;
  }
}

describe('built shell boot order', () => {
  it('runs the app module before the beacon module', { timeout: 120_000 }, async () => {
    const shell = await builtShell();
    expect(shell).toContain(BEACON_SRC);
    expect(shell.indexOf('<script type="module" crossorigin src="/static/')).toBeLessThan(
      shell.indexOf(BEACON_SRC),
    );
    expect(bootOrderProblems(shell)).toEqual([]);
  });
});
