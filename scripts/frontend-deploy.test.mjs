import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { treeDigest } from './build-digest.mjs';
import {
  deployedRoutes,
  cliOptions,
  deploySite,
  liveCspProblems,
  PROBE_KEY,
  PROBE_PATH,
  prerenderedRoutes,
} from './frontend-deploy.mjs';

const COMMIT = 'a'.repeat(40);
const hash = (text) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;
const BEACON_ORIGIN = 'https://static.cloudflareinsights.com';
const BEACON = `<script type="module" src="${BEACON_ORIGIN}/beacon.min.js" data-cf-beacon="{}"></script>`;

function tree(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'frontend-deploy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
  return root;
}

const page = (body = '') => `<!doctype html><html><head><script>t()</script>${body}</head></html>`;
const site = (t, extra = {}) =>
  tree(t, {
    'index.html': page(),
    'about/index.html': page(),
    'static/app-1234.js': 'console.log(1)',
    'favicon.svg': '<svg/>',
    ...extra,
  });
const headersWith = (csp) =>
  `HTTP/2 200\r\ncontent-type: text/html\r\ncontent-security-policy: ${csp}\r\n\r\n`;
const COVERING = headersWith(
  `default-src 'self'; script-src 'self' ${hash('t()')}; connect-src 'self'`,
);
const viewerCode = (routes) =>
  `var ROUTES = ${JSON.stringify(Object.fromEntries(routes.map((route) => [route, 1])))};
var HOME = "/about";
function handler(event) { return event.request; }`;

/** A stub `aws` that records every call; `failOn` makes the first call matching it throw. */
function stubAws({ routes = ['/about'], failOn, objects = [] } = {}) {
  const calls = [];
  const aws = (args, options = {}) => {
    calls.push({ args, input: options.input });
    if (failOn && failOn(args)) throw new Error('aws failed: ' + args.slice(0, 2).join(' '));
    if (args[1] === 'list-objects-v2') {
      // `--query Contents[].Key` prints null when nothing matches the prefix.
      const keys = objects.filter((key) => key.startsWith(option(args, '--prefix')));
      return JSON.stringify(keys.length > 0 ? keys : null) + '\n';
    }
    if (args[0] === 'cloudformation') {
      return JSON.stringify([
        { OutputKey: 'SiteBucketName', OutputValue: 'b' },
        { OutputKey: 'DistributionId', OutputValue: 'D' },
      ]);
    }
    if (args[1] === 'get-function') {
      // The CLI writes the function code to its outfile argument.
      writeFileSync(args.at(-1), viewerCode(routes));
      return JSON.stringify({ ETag: 'E1' });
    }
    if (args[1] === 'create-invalidation') return 'I123\n';
    return '';
  };
  return { aws, calls };
}

const label = ({ args }) => args.slice(0, 2).join(' ');
const isRecord = ({ args }) => args[3] === 's3://b/_release/frontend.json';
const isUpload = ({ args }) => args[0] === 's3' || args[1] === 'create-invalidation';
const FORBIDDEN = COVERING.replace('HTTP/2 200', 'HTTP/2 403');
const NOT_FOUND = COVERING.replace('HTTP/2 200', 'HTTP/2 404');
const option = (args, name) => args[args.indexOf(name) + 1];
const values = (args, name) => args.flatMap((arg, i) => (args[i - 1] === name ? [arg] : []));

describe('frontend-deploy', () => {
  it('matches the CDK route discovery', (t) => {
    const dist = tree(t, {
      'index.html': '',
      'about/index.html': '',
      'static/x/index.html': '',
      'a/b/index.html': '',
      'a/nothing.txt': '',
    });
    assert.deepEqual(prerenderedRoutes(dist), ['/a/b', '/about']);
  });

  it('parses the routes of the live viewer function', () => {
    assert.deepEqual(deployedRoutes(viewerCode(['/about', '/experience'])), [
      '/about',
      '/experience',
    ]);
    assert.throws(() => deployedRoutes('function handler() {}'), /ROUTES/);
  });

  it('reports what the live CSP misses', (t) => {
    const dist = site(t);
    assert.deepEqual(liveCspProblems(dist, COVERING), []);
    assert.ok(liveCspProblems(dist, headersWith("script-src 'self'")).length > 0);
  });

  it('refuses to deploy behind a Report-Only CSP or a non-2xx response', (t) => {
    const dist = site(t);
    const csp = `default-src 'self'; script-src 'self' ${hash('t()')}; connect-src 'self'`;
    for (const [headers, message] of [
      [`HTTP/2 200\r\ncontent-security-policy-report-only: ${csp}\r\n\r\n`, /report-only/i],
      ['HTTP/2 200\r\ncontent-type: text/html\r\n\r\n', /enforcing/],
      [`HTTP/2 403\r\ncontent-security-policy: ${csp}\r\n\r\n`, /2xx/],
      [`HTTP/2 503\r\ncontent-security-policy: ${csp}\r\n\r\n`, /2xx/],
    ]) {
      assert.throws(() => liveCspProblems(dist, headers), message);
      const { aws, calls } = stubAws();
      assert.throws(
        () => deploySite({ distDir: dist, stack: 'PortfolioStack', aws, headers, commit: COMMIT }),
        message,
      );
      assert.deepEqual(calls, []);
    }
  });

  it('reads status and CSP from the final response block of the capture', (t) => {
    const dist = site(t);
    const csp = `default-src 'self'; script-src 'self' ${hash('t()')}; connect-src 'self'`;
    const interim = `HTTP/1.1 100 Continue\r\n\r\n`;
    assert.deepEqual(liveCspProblems(dist, interim + COVERING), []);
    const proxy = `HTTP/1.1 200 Connection established\r\ncontent-security-policy: ${csp}\r\n\r\n`;
    // The final response is an error: an earlier 2xx block can't vouch for it.
    const failed = proxy + `HTTP/2 503\r\ncontent-security-policy: ${csp}\r\n\r\n`;
    const { aws, calls } = stubAws();
    assert.throws(
      () => deploySite({ distDir: dist, aws, headers: failed, commit: COMMIT }),
      /2xx.*503/,
    );
    assert.deepEqual(calls, []);
    // The proxy's CSP is not the page's.
    assert.throws(() => liveCspProblems(dist, proxy + 'HTTP/2 200\r\n\r\n'), /no enforcing/);
    // A final enforcing 200 after an interim block deploys.
    const ok = stubAws();
    deploySite({ distDir: dist, aws: ok.aws, headers: interim + COVERING, commit: COMMIT });
    assert.ok(ok.calls.some(isRecord));
  });

  it('refuses to upload when the live CSP does not cover the build', (t) => {
    for (const [dist, headers] of [
      // The inline-script hash is missing.
      [site(t), headersWith("default-src 'self'; script-src 'self'; connect-src 'self'")],
      // The build loads the beacon, and the live CSP doesn't allow its origin.
      [site(t, { 'about/index.html': page(BEACON) }), COVERING],
    ]) {
      const { aws, calls } = stubAws();
      assert.throws(
        () => deploySite({ distDir: dist, stack: 'PortfolioStack', aws, headers, commit: COMMIT }),
        /live CSP doesn't cover this build.*cd-infra/,
      );
      // The guard runs first: no describe-stacks, no s3, no invalidation.
      assert.deepEqual(calls, []);
    }
  });

  it('refuses to deploy a route the live viewer function does not know', (t) => {
    const dist = site(t, { 'new/index.html': page() });
    const { aws, calls } = stubAws({ routes: ['/about'] });
    assert.throws(
      () =>
        deploySite({
          distDir: dist,
          stack: 'PortfolioStack',
          aws,
          headers: COVERING,
          commit: COMMIT,
        }),
      /\/new.*infra deploy/,
    );
    assert.deepEqual(calls.map(label), [
      'cloudformation describe-stacks',
      'cloudfront get-function',
    ]);
    assert.ok(!calls.some(({ args }) => args[0] === 's3'));
  });

  it('uploads bundles, then the shell, invalidates, then prunes old bundles', (t) => {
    const dist = site(t, { 'about/index.html': page(BEACON) });
    const headers = headersWith(
      `default-src 'self'; script-src 'self' ${hash('t()')} ${BEACON_ORIGIN}; connect-src 'self' https://cloudflareinsights.com`,
    );
    const { aws, calls } = stubAws();
    const result = deploySite({
      distDir: dist,
      stack: 'PortfolioStack',
      aws,
      headers,
      commit: COMMIT,
    });
    assert.deepEqual(result, { bucket: 'b', distributionId: 'D', invalidationId: 'I123' });

    const [
      describe_,
      getFunction,
      pending,
      bundles,
      shell,
      invalidate,
      wait,
      prune,
      record,
      ...rest
    ] = calls;
    assert.deepEqual(rest, []);
    assert.deepEqual(describe_.args.slice(0, 4), [
      'cloudformation',
      'describe-stacks',
      '--stack-name',
      'PortfolioStack',
    ]);
    assert.deepEqual(getFunction.args.slice(0, 2), ['cloudfront', 'get-function']);
    assert.equal(option(getFunction.args, '--name'), 'PortfolioStack-spa-rewrite');
    assert.equal(option(getFunction.args, '--stage'), 'LIVE');

    // Before the first upload, the record says a deploy is under way (F-04).
    assert.ok(isRecord(pending));
    assert.deepEqual(JSON.parse(pending.input), {
      commit: COMMIT,
      digest: treeDigest(dist),
      pending: true,
    });

    assert.deepEqual(bundles.args.slice(0, 4), [
      's3',
      'sync',
      join(dist, 'static'),
      's3://b/static/',
    ]);
    assert.equal(option(bundles.args, '--cache-control'), 'public, max-age=31536000, immutable');
    assert.ok(!bundles.args.includes('--delete'));

    // An unconditional copy: sync skips a changed page whose size matches and whose S3 copy is
    // newer, which would leave the old shell live under a new release record.
    assert.deepEqual(shell.args.slice(0, 4), ['s3', 'cp', dist, 's3://b/']);
    assert.ok(shell.args.includes('--recursive'));
    assert.deepEqual(values(shell.args, '--exclude').toSorted(), [
      '_release/*',
      'assets/*',
      'static/*',
    ]);
    assert.equal(option(shell.args, '--cache-control'), 'public, max-age=0, must-revalidate');
    assert.ok(!shell.args.includes('--delete'));

    assert.deepEqual(invalidate.args.slice(0, 2), ['cloudfront', 'create-invalidation']);
    assert.equal(option(invalidate.args, '--distribution-id'), 'D');
    assert.deepEqual(values(invalidate.args, '--paths'), ['/*']);
    assert.deepEqual(wait.args.slice(0, 3), ['cloudfront', 'wait', 'invalidation-completed']);
    assert.equal(option(wait.args, '--distribution-id'), 'D');
    assert.equal(option(wait.args, '--id'), 'I123');

    assert.deepEqual(prune.args.slice(0, 4), [
      's3',
      'sync',
      join(dist, 'static'),
      's3://b/static/',
    ]);
    assert.ok(prune.args.includes('--delete'));
    assert.equal(option(prune.args, '--cache-control'), 'public, max-age=31536000, immutable');

    // The release record is written last, once the build is fully live.
    assert.deepEqual(record.args.slice(0, 4), ['s3', 'cp', '-', 's3://b/_release/frontend.json']);
    assert.equal(option(record.args, '--cache-control'), 'no-store');
    const written = JSON.parse(record.input);
    assert.deepEqual(Object.keys(written).toSorted(), [
      'commit',
      'digest',
      'inlineScriptHashes',
      'routes',
      'scriptOrigins',
    ]);
    assert.deepEqual(written, {
      commit: COMMIT,
      digest: treeDigest(dist),
      inlineScriptHashes: [hash('t()')],
      scriptOrigins: [BEACON_ORIGIN],
      routes: ['/about'],
    });
  });

  it('leaves a pending record, never a complete one, when any step fails', (t) => {
    const dist = site(t);
    const steps = [
      (args) => args[0] === 'cloudformation',
      (args) => args[1] === 'get-function',
      (args) => args[1] === 'sync' && args[3] === 's3://b/static/' && !args.includes('--delete'),
      (args) => args[1] === 'cp' && args[3] === 's3://b/',
      (args) => args[1] === 'create-invalidation',
      (args) => args[1] === 'wait',
      (args) => args[1] === 'sync' && args.includes('--delete'),
    ];
    for (const [index, failOn] of steps.entries()) {
      const { aws, calls } = stubAws({ failOn });
      assert.throws(
        () =>
          deploySite({
            distDir: dist,
            stack: 'PortfolioStack',
            aws,
            headers: COVERING,
            commit: COMMIT,
          }),
        /aws failed/,
        String(index),
      );
      const records = calls.filter(isRecord).map(({ input }) => JSON.parse(input));
      // The guards run before any write; from the first upload on, only the pending record exists.
      assert.deepEqual(
        records,
        index < 2 ? [] : [{ commit: COMMIT, digest: treeDigest(dist), pending: true }],
        `step ${index}`,
      );
    }
  });

  it('uploads every shell file unconditionally and syncs only content-hashed bundles', (t) => {
    // A changed page with the same size and an older mtime than its S3 copy: `s3 sync` would skip
    // it. The stub can't model S3, so pin the command form instead.
    const dist = site(t);
    const { aws, calls } = stubAws();
    deploySite({ distDir: dist, stack: 'PortfolioStack', aws, headers: COVERING, commit: COMMIT });
    const root = calls.filter(({ args }) => args[0] === 's3' && args[3] === 's3://b/');
    assert.equal(root.length, 1);
    assert.equal(root[0].args[1], 'cp');
    assert.ok(root[0].args.includes('--recursive'));
    for (const call of calls.filter(({ args }) => args[1] === 'sync')) {
      assert.equal(call.args[3], 's3://b/static/', 'sync only under static/');
    }
  });

  it('repeats the whole sequence on a re-run and writes the complete record only at the end', (t) => {
    const dist = site(t);
    const failing = stubAws({ failOn: (args) => args[1] === 'create-invalidation' });
    assert.throws(() =>
      deploySite({
        distDir: dist,
        stack: 'PortfolioStack',
        aws: failing.aws,
        headers: COVERING,
        commit: COMMIT,
      }),
    );
    assert.ok(failing.calls.filter(isRecord).every(({ input }) => JSON.parse(input).pending));
    const rerun = stubAws();
    deploySite({
      distDir: dist,
      stack: 'PortfolioStack',
      aws: rerun.aws,
      headers: COVERING,
      commit: COMMIT,
    });
    // The re-run uploads the shell again (cp, not a skipping sync) and records last.
    assert.deepEqual(
      failing.calls.map(label),
      rerun.calls.slice(0, failing.calls.length).map(label),
    );
    assert.ok(rerun.calls.some(({ args }) => args[1] === 'cp' && args[3] === 's3://b/'));
    assert.ok(isRecord(rerun.calls.at(-1)));
    assert.equal(JSON.parse(rerun.calls.at(-1).input).pending, undefined);
    assert.equal(rerun.calls.filter(isRecord).length, 2);
  });

  it('refuses a build with a symbolic link before any call', (t) => {
    const outside = tree(t, { 'secret.txt': 'outside the build' });
    for (const [name, target, type] of [
      ['linked.txt', join(outside, 'secret.txt'), 'file'],
      ['linked-dir', outside, process.platform === 'win32' ? 'junction' : 'dir'],
    ]) {
      const dist = site(t);
      try {
        symlinkSync(target, join(dist, name), type);
      } catch (error) {
        t.skip(`can't create a ${type} link here: ${error.code}`);
        return;
      }
      const { aws, calls } = stubAws();
      assert.throws(
        () =>
          deploySite({
            distDir: dist,
            stack: 'PortfolioStack',
            aws,
            headers: COVERING,
            commit: COMMIT,
          }),
        /not a regular file or directory/,
        name,
      );
      assert.deepEqual(calls, [], name);
    }
  });

  it('refuses a build that writes the reserved _release/ prefix', (t) => {
    const dist = site(t, { '_release/frontend.json': '{}' });
    const { aws, calls } = stubAws();
    assert.throws(
      () =>
        deploySite({
          distDir: dist,
          stack: 'PortfolioStack',
          aws,
          headers: COVERING,
          commit: COMMIT,
        }),
      /_release/,
    );
    assert.deepEqual(calls, []);
  });

  // F-02: assets/ belongs to assets:sync. The root copy excludes it, so a build file there would
  // be counted in the digest yet never published; refuse it before AWS access instead.
  it('refuses a build that writes under assets/', (t) => {
    for (const path of ['assets/photo.jpg', 'assets/nested/clip.mp4']) {
      const dist = site(t, { [path]: 'x' });
      const { aws, calls } = stubAws();
      assert.throws(
        () => deploySite({ distDir: dist, aws, headers: COVERING, commit: COMMIT }),
        /assets\/.*assets:sync/,
        path,
      );
      assert.deepEqual(calls, [], path);
    }
    // A name that only starts with "assets" is an ordinary page file.
    const { aws } = stubAws();
    deploySite({
      distDir: site(t, { 'assets.txt': 'x' }),
      aws,
      headers: COVERING,
      commit: COMMIT,
    });
  });

  it('never follows a link in any recursive upload, and never uploads _release/', (t) => {
    const dist = site(t);
    const { aws, calls } = stubAws();
    deploySite({ distDir: dist, stack: 'PortfolioStack', aws, headers: COVERING, commit: COMMIT });
    const recursive = calls.filter(
      ({ args }) => args[0] === 's3' && (args[1] === 'sync' || args.includes('--recursive')),
    );
    assert.equal(recursive.length, 3);
    for (const { args } of recursive)
      assert.ok(args.includes('--no-follow-symlinks'), args.join(' '));
    const root = recursive.find(({ args }) => args[3] === 's3://b/');
    assert.deepEqual(values(root.args, '--exclude').toSorted(), [
      '_release/*',
      'assets/*',
      'static/*',
    ]);
  });

  it('never deletes at the bucket root or under assets/', (t) => {
    const dist = site(t);
    const { aws, calls } = stubAws();
    deploySite({ distDir: dist, stack: 'PortfolioStack', aws, headers: COVERING, commit: COMMIT });
    const s3 = calls.filter(({ args }) => args[0] === 's3');
    for (const { args } of s3) {
      if (args.includes('--delete')) assert.equal(args[3], 's3://b/static/');
      if (args[3] === 's3://b/') assert.ok(values(args, '--exclude').includes('assets/*'));
      assert.ok(!args.some((arg) => arg.includes('/assets/') && arg.startsWith('s3://')));
      assert.notEqual(args[1], 'rm');
    }
  });

  // F-01 and CD-01: a new or recovered stack has no page at the probe path yet, so the live check
  // sees a 403 or 404 that still carries the enforcing CSP (FORBIDDEN, NOT_FOUND). The flag is
  // honored only while the probed page (about/index.html) and the release record are both absent.

  it('derives the first-publication sentinel from the probe path', () => {
    assert.equal(PROBE_PATH, '/about');
    assert.equal(PROBE_KEY, 'about/index.html');
  });

  it('publishes a first release behind a 403 or 404 while the probed page is missing', (t) => {
    const dist = site(t);
    // Empty, or interrupted after the root page: either way /about still answers 403 or 404.
    for (const objects of [['assets/photo.jpg'], ['index.html', 'favicon.svg', 'static/old.js']]) {
      for (const headers of [FORBIDDEN, NOT_FOUND]) {
        const { aws, calls } = stubAws({ objects });
        deploySite({ distDir: dist, aws, headers, commit: COMMIT, firstPublication: true });
        const lists = calls.filter(({ args }) => args[1] === 'list-objects-v2');
        assert.deepEqual(
          lists.map(({ args }) => [option(args, '--bucket'), option(args, '--prefix')]).toSorted(),
          [
            ['b', '_release/frontend.json'],
            ['b', 'about/index.html'],
          ],
        );
        for (const { args } of lists) {
          assert.equal(option(args, '--query'), 'Contents[].Key');
          assert.equal(option(args, '--output'), 'json');
        }
        // The check precedes every upload, and the full sequence still runs.
        assert.ok(
          calls.findLastIndex(({ args }) => args[1] === 'list-objects-v2') <
            calls.findIndex(isUpload),
        );
        assert.ok(calls.at(-1) && isRecord(calls.at(-1)));
        // No pending record: an interrupted first publication must leave the record absent, or
        // the retry would no longer qualify for first publication (CD-01). Absent reads as pending.
        assert.equal(calls.filter(isRecord).length, 1);
        assert.equal(JSON.parse(calls.at(-1).input).pending, undefined);
      }
    }
  });

  it('refuses first publication once the probed page or the record exists', (t) => {
    const dist = site(t);
    for (const objects of [
      ['index.html', 'about/index.html', '_release/frontend.json'],
      ['about/index.html'],
      ['_release/frontend.json'],
    ]) {
      for (const headers of [FORBIDDEN, COVERING]) {
        const { aws, calls } = stubAws({ objects });
        assert.throws(
          () => deploySite({ distDir: dist, aws, headers, commit: COMMIT, firstPublication: true }),
          /first-publication.*holds/,
          objects.join(','),
        );
        assert.ok(!calls.some(isUpload), objects.join(','));
        assert.ok(!calls.some(({ args }) => args[1] === 'get-function'));
      }
    }
    // A key that merely starts with a checked name doesn't count as the page.
    const { aws } = stubAws({ objects: ['about/index.html.bak', '_release/frontend.json.old'] });
    deploySite({ distDir: dist, aws, headers: FORBIDDEN, commit: COMMIT, firstPublication: true });
  });

  it('leaves every interrupted first publication a working retry', (t) => {
    const dist = site(t);
    // Interrupted after the root page: /about is still 403, so only the flag can proceed.
    const rootOnly = ['index.html', 'favicon.svg'];
    assert.throws(
      () =>
        deploySite({
          distDir: dist,
          aws: stubAws({ objects: rootOnly }).aws,
          headers: FORBIDDEN,
          commit: COMMIT,
        }),
      /2xx/,
    );
    const retry = stubAws({ objects: rootOnly });
    deploySite({
      distDir: dist,
      aws: retry.aws,
      headers: FORBIDDEN,
      commit: COMMIT,
      firstPublication: true,
    });
    assert.ok(retry.calls.some(isRecord));
    // Interrupted after about/index.html but before the record: /about now answers 200, the flag
    // refuses, and a normal retry proceeds.
    const pagesOnly = ['index.html', 'about/index.html', 'favicon.svg'];
    assert.throws(
      () =>
        deploySite({
          distDir: dist,
          aws: stubAws({ objects: pagesOnly }).aws,
          headers: COVERING,
          commit: COMMIT,
          firstPublication: true,
        }),
      /first-publication/,
    );
    const normal = stubAws({ objects: pagesOnly });
    deploySite({ distDir: dist, aws: normal.aws, headers: COVERING, commit: COMMIT });
    assert.ok(normal.calls.some(isRecord));
  });

  it('refuses an error response without first publication, and never lists the bucket', (t) => {
    const dist = site(t);
    for (const headers of [FORBIDDEN, NOT_FOUND]) {
      const { aws, calls } = stubAws();
      assert.throws(() => deploySite({ distDir: dist, aws, headers, commit: COMMIT }), /2xx/);
      assert.deepEqual(calls, []);
    }
    const { aws, calls } = stubAws({ objects: ['index.html'] });
    deploySite({ distDir: dist, aws, headers: COVERING, commit: COMMIT });
    assert.ok(!calls.some(({ args }) => args[1] === 'list-objects-v2'));
  });

  it('refuses a missing or malformed commit before any call', (t) => {
    const dist = site(t);
    for (const commit of [undefined, '', 'abc', 'A'.repeat(40)]) {
      const { aws, calls } = stubAws();
      assert.throws(
        () =>
          deploySite({ distDir: dist, stack: 'PortfolioStack', aws, headers: COVERING, commit }),
        /commit/,
      );
      assert.deepEqual(calls, []);
    }
  });
});

describe('frontend-deploy CLI', () => {
  it('takes --first-publication from the workflow input, and nothing else', () => {
    assert.deepEqual(cliOptions(['dist', 'h.txt']), {
      distDir: 'dist',
      headersFile: 'h.txt',
      stack: 'PortfolioStack',
      firstPublication: false,
    });
    assert.deepEqual(cliOptions(['--first-publication', 'dist', 'h.txt', 'OtherStack']), {
      distDir: 'dist',
      headersFile: 'h.txt',
      stack: 'OtherStack',
      firstPublication: true,
    });
    for (const argv of [
      [],
      ['dist'],
      ['dist', 'h.txt', 'S', 'extra'],
      ['--first-publication=true', 'dist', 'h.txt'],
      ['--force', 'dist', 'h.txt'],
    ]) {
      assert.equal(cliOptions(argv), undefined, argv.join(' '));
    }
  });
});
