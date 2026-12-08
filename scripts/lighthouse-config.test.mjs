import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const { ci } = JSON.parse(read('lighthouserc.json'));
const SIZES = ['script', 'stylesheet', 'font', 'document', 'total'];

describe('lighthouserc.json', () => {
  it('audits every content route', () => {
    const preview = read('scripts/lighthouse-preview.mjs');
    // The enforcing preview: the release CSP from the check-only synth, served like CloudFront.
    assert.equal(ci.collect.startServerCommand, 'node scripts/lighthouse-preview.mjs');
    assert.match(preview, /PREVIEW_CSP/);
    assert.match(preview, /csp-coverage\.mjs/);
    // Vite's own preview server, in-process, rooted at the frontend package.
    assert.match(preview, /await preview\(\{\s+root: frontend,/);
    assert.equal(ci.collect.staticDistDir, undefined);
    const routes = [
      ...read('frontend/src/content/pages.ts').matchAll(/^\s+path: '(\/[\w-]+)',$/gm),
    ].map((match) => match[1] + '/');
    assert.deepEqual(routes, ['/about/', '/experience/', '/projects/', '/contact/']);
    assert.deepEqual(
      ci.collect.url.map((url) => new URL(url).pathname),
      routes,
    );
    assert.equal(ci.collect.numberOfRuns, 3);
  });

  it('enforces the agreed budgets', () => {
    const { assertions } = ci.assert;
    assert.deepEqual(assertions['categories:accessibility'], ['error', { minScore: 1 }]);
    assert.deepEqual(assertions['categories:performance'], ['warn', { minScore: 0.9 }]);
    const sizes = Object.keys(assertions).filter((key) => /^resource-summary:.*:size$/.test(key));
    assert.deepEqual(
      sizes.toSorted(),
      SIZES.map((type) => `resource-summary:${type}:size`).toSorted(),
    );
    for (const key of sizes) {
      const [level, { maxNumericValue }] = assertions[key];
      assert.equal(level, 'error', key);
      assert.ok(Number.isInteger(maxNumericValue) && maxNumericValue > 0, key);
    }
    assert.equal(ci.upload.target, 'filesystem');
  });
});
