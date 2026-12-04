import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CSP_MAX_LENGTH,
  contentSecurityPolicy,
  externalScriptOrigins,
  inlineScriptHashes,
} from '../lib/csp';

const sha256 = (text: string) =>
  `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;

/** A temporary dist folder holding the given files (path relative to dist → contents). */
function dist(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'portfolio-csp-'));
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
  return root;
}

const page = (body: string) => `<!doctype html><html><head></head><body>${body}</body></html>`;
const BEACON =
  '<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon="{&quot;token&quot;:&quot;0123456789abcdef0123456789abcdef&quot;}"></script>';

describe('inlineScriptHashes', () => {
  it('hashes inline scripts exactly as browsers do', () => {
    const crlf = dist({ 'index.html': page('<script>\r\n  a();\r\n</script>') });
    const lf = dist({ 'index.html': page('<script>\n  a();\n</script>') });
    expect(inlineScriptHashes(crlf)).toEqual([sha256('\n  a();\n')]);
    expect(inlineScriptHashes(lf)).toEqual(inlineScriptHashes(crlf));
  });

  it('ignores external scripts and JSON-LD data blocks', () => {
    const external = dist({
      'index.html': page(
        '<script type="module" crossorigin src="/static/x.js"></script>' +
          BEACON +
          '<script type="application/ld+json">{"@type":"Person"}</script>' +
          '<script type="APPLICATION/JSON">{}</script>',
      ),
    });
    expect(inlineScriptHashes(external)).toEqual([]);
    const inlineModule = dist({ 'index.html': page('<script type="module">b()</script>') });
    expect(inlineScriptHashes(inlineModule)).toEqual([sha256('b()')]);
  });

  it('hashes the real theme bootstrap', () => {
    const source = readFileSync(join(__dirname, '../../frontend/index.html'), 'utf8');
    const text = /<script>([\s\S]*?)<\/script>/.exec(source)![1].replace(/\r\n?/g, '\n');
    expect(inlineScriptHashes(dist({ 'index.html': source }))).toEqual([sha256(text)]);
  });

  it('collects pages recursively and skips static/', () => {
    const root = dist({
      'index.html': page('<script>a()</script>'),
      'about/index.html': page('<script>b()</script><script>a()</script>'),
      'static/nested/index.html': page('<script>c()</script>'),
    });
    expect(inlineScriptHashes(root)).toEqual([sha256('a()'), sha256('b()')].toSorted());
  });
});

describe('externalScriptOrigins', () => {
  it('finds external script origins', () => {
    expect(externalScriptOrigins(dist({ 'about/index.html': page(BEACON) }))).toEqual([
      'https://static.cloudflareinsights.com',
    ]);
    expect(
      externalScriptOrigins(
        dist({ 'index.html': page('<script type="module" src="/static/x.js"></script>') }),
      ),
    ).toEqual([]);
  });
});

describe('contentSecurityPolicy', () => {
  const analytics = {
    scriptHashes: ["'sha256-AAA='"],
    scriptOrigins: ['https://static.cloudflareinsights.com'],
    connectOrigins: ['https://cloudflareinsights.com'],
  };

  it('builds the enforcing policy', () => {
    expect(contentSecurityPolicy({ ...analytics, mode: 'enforce' })).toBe(
      "default-src 'none'; script-src 'self' 'sha256-AAA=' https://static.cloudflareinsights.com; " +
        "style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self' https://cloudflareinsights.com; " +
        "base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; upgrade-insecure-requests",
    );
  });

  it('leaves out empty allowlists', () => {
    const csp = contentSecurityPolicy({
      scriptHashes: ["'sha256-AAA='"],
      scriptOrigins: [],
      connectOrigins: [],
      mode: 'enforce',
    });
    expect(csp).toContain("script-src 'self' 'sha256-AAA='; ");
    expect(csp).toContain("connect-src 'self'; ");
  });

  it('drops upgrade-insecure-requests in report-only', () => {
    const csp = contentSecurityPolicy({ ...analytics, mode: 'report-only' });
    expect(csp).not.toContain('upgrade-insecure-requests');
    expect(csp).toBe(
      contentSecurityPolicy({ ...analytics, mode: 'enforce' }).replace(
        '; upgrade-insecure-requests',
        '',
      ),
    );
  });

  it('never allows unsafe sources', () => {
    for (const mode of ['enforce', 'report-only'] as const) {
      const csp = contentSecurityPolicy({ ...analytics, mode });
      expect(csp).not.toMatch(/unsafe-|strict-dynamic|\*|data:|blob:|http:/);
    }
    for (const origin of [
      'http://x.example',
      'https://*.example',
      'https://x.example/path',
      "'unsafe-inline'",
      'data:',
      'https://X.example',
    ]) {
      expect(() =>
        contentSecurityPolicy({ ...analytics, scriptOrigins: [origin], mode: 'enforce' }),
      ).toThrow(/origin/);
      expect(() =>
        contentSecurityPolicy({ ...analytics, connectOrigins: [origin], mode: 'enforce' }),
      ).toThrow(/origin/);
    }
  });

  it('refuses a policy CloudFront cannot carry', () => {
    const scriptHashes = Array.from({ length: 40 }, (_, i) => sha256(`s${i}()`));
    expect(CSP_MAX_LENGTH).toBe(1783);
    expect(() =>
      contentSecurityPolicy({
        scriptHashes,
        scriptOrigins: [],
        connectOrigins: [],
        mode: 'enforce',
      }),
    ).toThrow(/1783/);
  });
});
