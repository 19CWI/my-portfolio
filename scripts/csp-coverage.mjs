// Independent post-synth check: does the synthesized (or live) Content-Security-Policy cover the
// built pages? It re-implements the extraction in infra/lib/csp.ts on purpose and imports nothing
// from infra, so the two implementations cross-check each other.
//
//   node scripts/csp-coverage.mjs <dist-dir> <cloud-assembly-dir> [--print]
//   curl -sI https://example.com/about | node scripts/csp-coverage.mjs <dist-dir> - [--print]
//
// Exit 0 when covered, 1 with one line per problem on stderr. --print prints the CSP value.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const UNSAFE = ["'unsafe-inline'", "'unsafe-eval'", "'unsafe-hashes'", "'strict-dynamic'"];
const NOT_EXECUTED = ['application/ld+json', 'application/json'];
const isOrigin = (source) => source.startsWith('https://');
// Cloudflare Web Analytics: the recognized beacon script posts to this exact endpoint origin.
const CLOUDFLARE_BEACON = 'https://static.cloudflareinsights.com/beacon.min.js';
const CLOUDFLARE_ENDPOINT = 'https://cloudflareinsights.com';

function pages(distDir) {
  const found = [];
  const visit = (dir, depth) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        // Hashed bundles live in the top-level static/; no page there is served as HTML.
        if (depth > 0 || entry.name !== 'static') visit(path, depth + 1);
      } else if (/\.html$/i.test(entry.name)) {
        found.push(path);
      }
    }
  };
  visit(distDir, 0);
  return found.toSorted();
}

function attr(openTag, name) {
  for (const m of openTag.matchAll(/([^\s=/>]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/g)) {
    if (m[1].toLowerCase() !== name) continue;
    const raw = m[2] ?? '';
    return /^["']/.test(raw) ? raw.slice(1, -1) : raw;
  }
  return undefined;
}

function scriptsIn(html) {
  const out = [];
  const re = /<script(\s[^>]*)?>([\s\S]*?)<\/script\s*>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) out.push({ open: m[1] ?? '', body: m[2] });
  return out;
}

function directives(csp) {
  const map = new Map();
  for (const part of csp.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) map.set(name.toLowerCase(), sources);
  }
  return map;
}

/**
 * One script tag as the CSP sees it: `{ inline: "'sha256-…'" }`, `{ external: URL }`, or null for
 * a same-origin script or a data block that never executes.
 */
function classify(open, body) {
  const src = attr(open, 'src');
  if (src !== undefined) {
    const url = new URL(src, 'https://same-origin.invalid/');
    return url.origin === 'https://same-origin.invalid' ? null : { external: url };
  }
  const type = (attr(open, 'type') ?? '').trim().toLowerCase();
  if (NOT_EXECUTED.includes(type)) return null;
  const digest = createHash('sha256')
    .update(body.replaceAll('\r\n', '\n').replaceAll('\r', '\n'), 'utf8')
    .digest('base64');
  return { inline: `'sha256-${digest}'` };
}

/** The inline-script hashes and external script origins the pages need, deduped and sorted. */
export function buildScripts(distDir) {
  const hashes = new Set();
  const origins = new Set();
  for (const file of pages(distDir)) {
    for (const { open, body } of scriptsIn(readFileSync(file, 'utf8'))) {
      const script = classify(open, body);
      if (script?.inline) hashes.add(script.inline);
      if (script?.external) origins.add(script.external.origin);
    }
  }
  return { inlineScriptHashes: [...hashes].toSorted(), scriptOrigins: [...origins].toSorted() };
}

/** Problems that keep `csp` from covering the pages in `distDir`; empty means covered. */
export function coverageProblems(distDir, csp) {
  const problems = [];
  const policy = directives(csp);
  const scriptSrc = policy.get('script-src') ?? [];
  const connectSrc = policy.get('connect-src') ?? [];
  let externalScripts = 0;
  let cloudflareBeacon = false;

  for (const file of pages(distDir)) {
    const html = readFileSync(file, 'utf8');
    const where = relative(distDir, file).replaceAll('\\', '/');
    for (const { open, body } of scriptsIn(html)) {
      const script = classify(open, body);
      if (script?.external) {
        const url = script.external;
        externalScripts += 1;
        if (url.origin + url.pathname === CLOUDFLARE_BEACON) cloudflareBeacon = true;
        if (!scriptSrc.includes(url.origin)) {
          problems.push(`${where}: external script origin ${url.origin} is not in script-src`);
        }
      } else if (script?.inline && !scriptSrc.includes(script.inline)) {
        problems.push(`${where}: inline script ${script.inline} is not in script-src`);
      }
    }
    if (/<style[\s>]/i.test(html) || /\sstyle\s*=/i.test(html)) {
      problems.push(`${where}: inline style (style-src has no 'unsafe-inline')`);
    }
  }

  if (cloudflareBeacon) {
    if (!connectSrc.includes(CLOUDFLARE_ENDPOINT)) {
      problems.push(
        `the build loads the Cloudflare beacon but connect-src lacks ${CLOUDFLARE_ENDPOINT}`,
      );
    }
  } else if (externalScripts > 0 && !connectSrc.some(isOrigin)) {
    problems.push('the build loads an external script but connect-src allows no beacon origin');
  }
  if (externalScripts === 0 && (scriptSrc.some(isOrigin) || connectSrc.some(isOrigin))) {
    problems.push(
      'the build has no external script, but script-src or connect-src lists an https:// origin',
    );
  }
  for (const keyword of UNSAFE) {
    if (csp.includes(keyword)) problems.push(`the CSP contains ${keyword}`);
  }
  return problems;
}

/** The CSP value of the template's response headers policy, Report-Only or enforcing. */
export function cspFromTemplate(template) {
  const policies = Object.values(template.Resources ?? {}).filter(
    (r) => r.Type === 'AWS::CloudFront::ResponseHeadersPolicy',
  );
  if (policies.length !== 1) {
    throw new Error(
      `Expected one AWS::CloudFront::ResponseHeadersPolicy, found ${policies.length}`,
    );
  }
  const config = policies[0].Properties.ResponseHeadersPolicyConfig;
  const values = [
    ...(config.CustomHeadersConfig?.Items ?? [])
      .filter((item) => item.Header.toLowerCase() === 'content-security-policy-report-only')
      .map((item) => item.Value),
    config.SecurityHeadersConfig?.ContentSecurityPolicy?.ContentSecurityPolicy,
  ].filter((value) => typeof value === 'string');
  if (values.length !== 1)
    throw new Error(`Expected one CSP in the policy, found ${values.length}`);
  return values[0];
}

/** The CSP value from raw response headers (`curl -sI`), either header name. */
export function cspFromHeaders(text) {
  const values = text
    .split(/\r?\n/)
    .map((line) => /^content-security-policy(?:-report-only)?\s*:(.*)$/i.exec(line))
    .filter(Boolean)
    .map((m) => m[1].trim());
  if (values.length !== 1) {
    throw new Error(`Expected one Content-Security-Policy header, found ${values.length}`);
  }
  return values[0];
}

/** The template of the one stack the cloud assembly's manifest names. */
export function stackTemplatePath(assemblyDir) {
  const manifest = JSON.parse(readFileSync(join(assemblyDir, 'manifest.json'), 'utf8'));
  const stacks = Object.values(manifest.artifacts ?? {}).filter(
    (artifact) => artifact.type === 'aws:cloudformation:stack',
  );
  if (stacks.length !== 1) {
    throw new Error(`Expected exactly one stack in ${assemblyDir}, found ${stacks.length}`);
  }
  return join(assemblyDir, stacks[0].properties.templateFile);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  const print = args.includes('--print');
  const [distDir, source] = args.filter((arg) => arg !== '--print');
  if (!distDir || !source) {
    console.error(
      'Usage: node scripts/csp-coverage.mjs <dist-dir> <cloud-assembly-dir|-> [--print]',
    );
    process.exit(2);
  }
  const csp =
    source === '-'
      ? cspFromHeaders(readFileSync(0, 'utf8'))
      : cspFromTemplate(JSON.parse(readFileSync(stackTemplatePath(source), 'utf8')));
  if (print) console.log(csp);
  const problems = coverageProblems(distDir, csp);
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }
  if (!print) console.log(`csp-coverage: ${distDir} is covered by the CSP from ${source}`);
}
