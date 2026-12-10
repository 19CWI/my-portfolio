import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  coverageProblems,
  cspFromHeaders,
  cspFromTemplate,
  enforcingCspFromHeaders,
  requirementProblems,
  stackTemplatePath,
} from './csp-coverage.mjs';

const CLI = fileURLToPath(new URL('./csp-coverage.mjs', import.meta.url));
const hash = (text) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;
const THEME = '\n  theme();\n';
const BEACON =
  '<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon="{&quot;token&quot;:&quot;0123456789abcdef0123456789abcdef&quot;}"></script>';

function dir(files) {
  const root = mkdtempSync(join(tmpdir(), 'csp-coverage-'));
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
  return root;
}

const page = (body = '') =>
  `<!doctype html><html><head><script>${THEME}</script>` +
  '<script type="module" crossorigin src="/static/index-abc.js"></script>' +
  `<script type="application/ld+json">{"@type":"Person"}</script></head><body>${body}</body></html>`;

const policy = ({ hashes = [hash(THEME)], scriptOrigins = [], connectOrigins = [] } = {}) =>
  [
    "default-src 'none'",
    ["script-src 'self'", ...hashes, ...scriptOrigins].join(' '),
    "style-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    ["connect-src 'self'", ...connectOrigins].join(' '),
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ].join('; ');

const CLOUDFLARE = {
  scriptOrigins: ['https://static.cloudflareinsights.com'],
  connectOrigins: ['https://cloudflareinsights.com'],
};

/** A template holding one response headers policy with this config. */
const headersTemplate = (config) => ({
  Resources: {
    Other: { Type: 'AWS::S3::Bucket', Properties: {} },
    Headers: {
      Type: 'AWS::CloudFront::ResponseHeadersPolicy',
      Properties: { ResponseHeadersPolicyConfig: config },
    },
  },
});

const manifest = (artifacts) => JSON.stringify({ version: '1', artifacts });
const stack = (file) => ({
  type: 'aws:cloudformation:stack',
  properties: { templateFile: file },
});

test('a build without analytics is covered by self and its hashes', () => {
  const dist = dir({
    'index.html': page(),
    'about/index.html': page(),
    'static/index-abc.js': '',
    'static/nested/index.html': '<script>ignored()</script><p style="x">',
  });
  assert.deepEqual(coverageProblems(dist, policy()), []);
});

test('a build with the beacon is covered when both Cloudflare origins are allowed', () => {
  const dist = dir({ 'index.html': page(BEACON), 'about/index.html': page(BEACON) });
  assert.deepEqual(coverageProblems(dist, policy(CLOUDFLARE)), []);
});

test('reads the first of duplicate directives, as a browser enforces it', () => {
  // A browser enforces the first script-src and ignores the later, looser one.
  const dist = dir({ 'index.html': page(BEACON) });
  for (const narrow of ["script-src 'self'", "SCRIPT-SRC 'self'"]) {
    const csp = narrow + '; ' + policy({ ...CLOUDFLARE });
    assert.ok(coverageProblems(dist, csp).some((problem) => /is not in script-src/.test(problem)));
    const record = { inlineScriptHashes: [hash(THEME)], scriptOrigins: CLOUDFLARE.scriptOrigins };
    assert.ok(
      requirementProblems(record, csp).some((problem) => /is not in script-src/.test(problem)),
    );
  }
  // The same policy without the leading duplicate is covered.
  assert.deepEqual(coverageProblems(dist, policy({ ...CLOUDFLARE })), []);
  assert.deepEqual(
    requirementProblems(
      { inlineScriptHashes: [hash(THEME)], scriptOrigins: CLOUDFLARE.scriptOrigins },
      policy({ ...CLOUDFLARE }),
    ),
    [],
  );
  // A later duplicate connect-src can't supply the beacon endpoint either.
  const late =
    policy({ scriptOrigins: CLOUDFLARE.scriptOrigins }) +
    '; connect-src https://cloudflareinsights.com';
  assert.ok(coverageProblems(dist, late).some((problem) => /connect-src lacks/.test(problem)));
});

test('reports an inline script whose hash is not allowed, CRLF normalized', () => {
  const dist = dir({ 'index.html': page().replace(THEME, THEME.replace(/\n/g, '\r\n')) });
  assert.deepEqual(coverageProblems(dist, policy()), []);
  const changed = dir({ 'about/index.html': page().replace('theme()', 'theme(1)') });
  // A relative dist path, as the CLI gets it, labels pages relative to the dist folder.
  const problems = coverageProblems(relative(process.cwd(), changed), policy());
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^about\/index\.html: inline script/);
  assert.ok(problems[0].includes(hash(THEME.replace('theme()', 'theme(1)'))));
});

test('reports an external script whose origin is not allowed', () => {
  const dist = dir({ 'index.html': page(BEACON) });
  const problems = coverageProblems(dist, policy({ connectOrigins: CLOUDFLARE.connectOrigins }));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /https:\/\/static\.cloudflareinsights\.com/);
});

test('reports an external script without a connect-src origin for its beacon', () => {
  const dist = dir({ 'index.html': page(BEACON) });
  const problems = coverageProblems(dist, policy({ scriptOrigins: CLOUDFLARE.scriptOrigins }));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /connect-src/);
});

test('requires the exact Cloudflare beacon endpoint when the beacon script is present', () => {
  const dist = dir({ 'index.html': page(BEACON) });
  const problems = coverageProblems(
    dist,
    policy({ scriptOrigins: CLOUDFLARE.scriptOrigins, connectOrigins: ['https://example.com'] }),
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0], /connect-src/);
  assert.ok(problems[0].includes('https://cloudflareinsights.com'), problems[0]);
});

test('the live-header path rejects a beacon build whose connect-src lacks the endpoint', () => {
  const dist = dir({ 'index.html': page(BEACON) });
  const live = spawnSync(process.execPath, [CLI, dist, '-'], {
    encoding: 'utf8',
    input:
      'HTTP/2 200\ncontent-security-policy-report-only: ' +
      policy({ scriptOrigins: CLOUDFLARE.scriptOrigins, connectOrigins: ['https://example.com'] }) +
      '\n',
  });
  assert.equal(live.status, 1);
  assert.equal(live.stderr.trim().split('\n').length, 1);
  assert.match(live.stderr, /https:\/\/cloudflareinsights\.com/);
  const covered = spawnSync(process.execPath, [CLI, dist, '-'], {
    encoding: 'utf8',
    input: `HTTP/2 200\ncontent-security-policy-report-only: ${policy(CLOUDFLARE)}\n`,
  });
  assert.equal(covered.status, 0, covered.stderr);
});

test('reports allowlists in a build without an external script', () => {
  const dist = dir({ 'index.html': page() });
  for (const lists of [
    { scriptOrigins: CLOUDFLARE.scriptOrigins },
    { connectOrigins: CLOUDFLARE.connectOrigins },
  ]) {
    const problems = coverageProblems(dist, policy(lists));
    assert.equal(problems.length, 1);
    assert.match(problems[0], /no external script/);
  }
});

test('reports inline style attributes and style elements', () => {
  const attr = coverageProblems(
    dir({ 'index.html': page('<div style="aspect-ratio:1">') }),
    policy(),
  );
  assert.equal(attr.length, 1);
  assert.match(attr[0], /style/);
  const element = coverageProblems(dir({ 'index.html': page('<style>p{}</style>') }), policy());
  assert.equal(element.length, 1);
  assert.match(element[0], /style/);
});

test('reports unsafe keywords anywhere in the policy', () => {
  const dist = dir({ 'index.html': page() });
  for (const keyword of [
    "'unsafe-inline'",
    "'unsafe-eval'",
    "'unsafe-hashes'",
    "'strict-dynamic'",
  ]) {
    const problems = coverageProblems(dist, policy() + `; style-src-attr ${keyword}`);
    assert.ok(
      problems.some((p) => p.includes(keyword)),
      keyword,
    );
  }
});

test('reads the Report-Only custom header or the enforcing header from a template', () => {
  assert.equal(
    cspFromTemplate(
      headersTemplate({
        CustomHeadersConfig: {
          Items: [{ Header: 'Content-Security-Policy-Report-Only', Value: 'a', Override: true }],
        },
        SecurityHeadersConfig: {},
      }),
    ),
    'a',
  );
  assert.equal(
    cspFromTemplate(
      headersTemplate({
        SecurityHeadersConfig: {
          ContentSecurityPolicy: { ContentSecurityPolicy: 'b', Override: true },
        },
      }),
    ),
    'b',
  );
  assert.throws(() => cspFromTemplate(headersTemplate({ SecurityHeadersConfig: {} })), /CSP/);
  assert.throws(() => cspFromTemplate({ Resources: {} }), /ResponseHeadersPolicy/);
});

test('reads either CSP header from raw response headers, case-insensitively', () => {
  assert.equal(
    cspFromHeaders('HTTP/2 200\r\ncontent-type: text/html\r\nContent-Security-Policy: a b\r\n\r\n'),
    'a b',
  );
  assert.equal(cspFromHeaders('HTTP/2 200\ncontent-security-policy-report-only:  c d \n'), 'c d');
  assert.throws(
    () => cspFromHeaders('HTTP/2 200\ncontent-type: text/html\n'),
    /Content-Security-Policy/,
  );
});

test('finds the one stack template the manifest names', () => {
  const assembly = dir({
    'manifest.json': manifest({
      PortfolioStack: stack('PortfolioStack.template.json'),
      Assets: { type: 'cdk:asset-manifest', properties: { file: 'x.assets.json' } },
    }),
    'PortfolioStack.template.json': '{}',
    'PortfolioSecurityValidationStack.template.json': '{}',
  });
  assert.equal(stackTemplatePath(assembly), join(assembly, 'PortfolioStack.template.json'));
  assert.throws(() => stackTemplatePath(dir({ 'manifest.json': manifest({}) })), /exactly one/);
  assert.throws(
    () =>
      stackTemplatePath(
        dir({ 'manifest.json': manifest({ A: stack('a.json'), B: stack('b.json') }) }),
      ),
    /exactly one/,
  );
});

test('the CLI exits 0 when covered and 1 with one line per problem', () => {
  const dist = dir({ 'index.html': page() });
  const template = {
    Resources: {
      Headers: {
        Type: 'AWS::CloudFront::ResponseHeadersPolicy',
        Properties: {
          ResponseHeadersPolicyConfig: {
            SecurityHeadersConfig: {
              ContentSecurityPolicy: { ContentSecurityPolicy: policy(), Override: true },
            },
          },
        },
      },
    },
  };
  const assembly = dir({
    'manifest.json': JSON.stringify({
      artifacts: {
        S: { type: 'aws:cloudformation:stack', properties: { templateFile: 'S.template.json' } },
      },
    }),
    'S.template.json': JSON.stringify(template),
  });
  const covered = spawnSync(process.execPath, [CLI, dist, assembly], { encoding: 'utf8' });
  assert.equal(covered.status, 0, covered.stderr);
  const printed = spawnSync(process.execPath, [CLI, dist, assembly, '--print'], {
    encoding: 'utf8',
  });
  assert.equal(printed.stdout.trim(), policy());
  const live = spawnSync(process.execPath, [CLI, dist, '-'], {
    encoding: 'utf8',
    input: `HTTP/2 200\ncontent-security-policy-report-only: ${policy({ hashes: [] })}\n`,
  });
  assert.equal(live.status, 1);
  assert.equal(live.stderr.trim().split('\n').length, 1);
  assert.match(live.stderr, /inline script/);
});

// The deploy gate (frontend-deploy.mjs and G3's credential-free preflight) requires an enforcing
// policy on a 2xx response; the synth and audit paths keep accepting Report-Only.
test('enforcingCspFromHeaders accepts only an enforcing CSP on a 2xx response', () => {
  const csp = policy();
  assert.equal(enforcingCspFromHeaders(`HTTP/2 200\r\ncontent-security-policy: ${csp}\r\n`), csp);
  assert.equal(
    enforcingCspFromHeaders(`HTTP/1.1 204 No Content\nContent-Security-Policy: ${csp}\n`),
    csp,
  );
  assert.throws(
    () => enforcingCspFromHeaders(`HTTP/2 200\ncontent-security-policy-report-only: ${csp}\n`),
    /report-only.*enforcing/i,
  );
  assert.throws(
    () => enforcingCspFromHeaders('HTTP/2 200\ncontent-type: text/html\n'),
    /enforcing/,
  );
  for (const status of [
    'HTTP/2 403',
    'HTTP/2 500',
    'HTTP/1.1 301 Moved Permanently',
    'HTTP/2 404',
  ]) {
    assert.throws(
      () => enforcingCspFromHeaders(`${status}\ncontent-security-policy: ${csp}\n`),
      /2xx/,
      status,
    );
  }
  assert.throws(() => enforcingCspFromHeaders(`content-security-policy: ${csp}\n`), /2xx/);
});

test('the CLI declines Report-Only or a non-2xx response with --require-enforcing', () => {
  const dist = dir({ 'index.html': page(), 'static/index-abc.js': '' });
  const run = (input, flags = ['--require-enforcing']) =>
    spawnSync(process.execPath, [CLI, dist, '-', ...flags], { encoding: 'utf8', input });
  const enforcing = run(`HTTP/2 200\ncontent-security-policy: ${policy()}\n`);
  assert.equal(enforcing.status, 0, enforcing.stderr);
  const reportOnly = run(`HTTP/2 200\ncontent-security-policy-report-only: ${policy()}\n`);
  assert.equal(reportOnly.status, 1);
  assert.match(reportOnly.stderr, /report-only/i);
  const forbidden = run(`HTTP/2 403\ncontent-security-policy: ${policy()}\n`);
  assert.equal(forbidden.status, 1);
  assert.match(forbidden.stderr, /2xx/);
  // Without the flag, the audit path still reads a Report-Only header.
  assert.equal(run(`HTTP/2 200\ncontent-security-policy-report-only: ${policy()}\n`, []).status, 0);
  // The flag applies to live headers only.
  assert.equal(
    spawnSync(process.execPath, [CLI, dist, dist, '--require-enforcing'], { encoding: 'utf8' })
      .status,
    2,
  );
});

// F-03: a capture can hold several response blocks (an interim 100 Continue, or a proxy's
// CONNECT reply); only the final response is the page.
test('status and CSP come from the final response block of the capture', () => {
  const csp = policy();
  const stale = policy({ hashes: [] });
  const continued = `HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nContent-Security-Policy: ${csp}\r\n\r\n`;
  assert.equal(enforcingCspFromHeaders(continued), csp);
  assert.equal(cspFromHeaders(continued), csp);
  const proxied = `HTTP/1.1 200 Connection established\r\ncontent-security-policy: ${stale}\r\n\r\nHTTP/2 200\r\ncontent-security-policy: ${csp}\r\n\r\n`;
  assert.equal(enforcingCspFromHeaders(proxied), csp);
  assert.equal(cspFromHeaders(proxied), csp);
  // An earlier 2xx block can't vouch for a final error, nor an earlier CSP for a final block
  // without one.
  assert.throws(
    () =>
      enforcingCspFromHeaders(
        `HTTP/1.1 200 Connection established\r\n\r\nHTTP/2 503\r\ncontent-security-policy: ${csp}\r\n`,
      ),
    /2xx.*503/,
  );
  assert.throws(
    () =>
      enforcingCspFromHeaders(
        `HTTP/1.1 200 Connection established\r\ncontent-security-policy: ${csp}\r\n\r\nHTTP/2 200\r\n\r\n`,
      ),
    /no enforcing/,
  );
  // The CLI reads the final block too.
  const dist = dir({ 'index.html': page(), 'static/index-abc.js': '' });
  const cli = spawnSync(process.execPath, [CLI, dist, '-', '--require-enforcing'], {
    encoding: 'utf8',
    input: continued,
  });
  assert.equal(cli.status, 0, cli.stderr);
});

// F-01: the first publication to a new or recovered stack finds no /about page yet. The headers
// policy also applies to error responses, so a 403 or 404 that carries the enforcing CSP still
// proves the policy; the publisher then requires an empty bucket.
test('first publication accepts a 403 or 404 that carries the enforcing CSP', () => {
  const csp = policy();
  const first = { firstPublication: true };
  for (const status of ['HTTP/2 403', 'HTTP/2 404', 'HTTP/1.1 404 Not Found', 'HTTP/2 200']) {
    assert.equal(
      enforcingCspFromHeaders(`${status}\ncontent-security-policy: ${csp}\n`, first),
      csp,
      status,
    );
  }
  for (const status of [
    'HTTP/2 500',
    'HTTP/2 503',
    'HTTP/1.1 301 Moved Permanently',
    'HTTP/2 401',
  ]) {
    assert.throws(
      () => enforcingCspFromHeaders(`${status}\ncontent-security-policy: ${csp}\n`, first),
      /2xx, 403 or 404/,
      status,
    );
  }
  assert.throws(
    () =>
      enforcingCspFromHeaders(`HTTP/2 403\ncontent-security-policy-report-only: ${csp}\n`, first),
    /report-only/i,
  );
  assert.throws(() => enforcingCspFromHeaders('HTTP/2 404\n\n', first), /no enforcing/);
  // Without the flag, an error response is still declined.
  assert.throws(
    () => enforcingCspFromHeaders(`HTTP/2 403\ncontent-security-policy: ${csp}\n`),
    /2xx/,
  );
});

test('the CLI passes --first-publication to the enforcing check only', () => {
  const dist = dir({ 'index.html': page(), 'static/index-abc.js': '' });
  const run = (input, flags) =>
    spawnSync(process.execPath, [CLI, ...flags, dist, '-'], { encoding: 'utf8', input });
  const forbidden = `HTTP/2 403\ncontent-security-policy: ${policy()}\n`;
  const first = run(forbidden, ['--require-enforcing', '--first-publication']);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(run(forbidden, ['--require-enforcing']).status, 1);
  const failed = run(`HTTP/2 500\ncontent-security-policy: ${policy()}\n`, [
    '--require-enforcing',
    '--first-publication',
  ]);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /2xx, 403 or 404/);
  // It only means something with --require-enforcing on live headers.
  assert.equal(run(forbidden, ['--first-publication']).status, 2);
});
