import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Content-Security-Policy derived from the built site at synth time.
 *
 * `scripts/csp-coverage.mjs` re-implements the extraction below on purpose: it re-hashes the built
 * pages independently and checks them against the synthesized header, so a bug here can't hide
 * behind a shared helper.
 */

export type CspMode = 'report-only' | 'enforce';

/** CloudFront's limit for a CSP value and for a custom header value. */
export const CSP_MAX_LENGTH = 1783;

const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
/** Data blocks: never executed, so `script-src` doesn't apply (JSON-LD among them). */
const DATA_BLOCK_TYPES = new Set(['application/ld+json', 'application/json']);
const ORIGIN = /^https:\/\/[a-z0-9.-]+(:\d+)?$/;
const SELF = 'https://self.invalid';

/** HTML files of the build, recursively, leaving out the hashed bundle folder `static/`. */
function htmlFiles(distPath: string): string[] {
  const files: string[] = [];
  const walk = (dir: string, top: boolean) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!(top && entry.name === 'static')) walk(path, false);
      } else if (entry.name.toLowerCase().endsWith('.html')) {
        files.push(path);
      }
    }
  };
  walk(distPath, true);
  return files;
}

function attribute(attrs: string, name: string): string | undefined {
  const match = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
    'i',
  ).exec(attrs);
  return match ? (match[1] ?? match[2] ?? match[3]) : undefined;
}

function scripts(distPath: string): { attrs: string; text: string }[] {
  return htmlFiles(distPath).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(SCRIPT)].map((m) => ({ attrs: m[1], text: m[2] })),
  );
}

/** `'sha256-…'` for every inline executable <script> in dist/**\/*.html (not under static/), deduped and sorted. */
export function inlineScriptHashes(distPath: string): string[] {
  const hashes = new Set<string>();
  for (const { attrs, text } of scripts(distPath)) {
    if (attribute(attrs, 'src') !== undefined) continue;
    const type = attribute(attrs, 'type')?.trim().toLowerCase();
    // Every other type counts as executable, which is conservative.
    if (type && DATA_BLOCK_TYPES.has(type)) continue;
    // Browsers hash the parsed text, and the HTML parser normalizes newlines.
    const normalized = text.replace(/\r\n?/g, '\n');
    hashes.add(`'sha256-${createHash('sha256').update(normalized, 'utf8').digest('base64')}'`);
  }
  return [...hashes].toSorted();
}

/** Origins (`https://host[:port]`) of every external <script src> that isn't same-origin, deduped and sorted. */
export function externalScriptOrigins(distPath: string): string[] {
  const origins = new Set<string>();
  for (const { attrs } of scripts(distPath)) {
    const src = attribute(attrs, 'src');
    if (src === undefined) continue;
    const { origin } = new URL(src.trim(), SELF);
    if (origin !== SELF) origins.add(origin);
  }
  return [...origins].toSorted();
}

function checkOrigins(list: string, origins: string[]): void {
  for (const origin of origins) {
    if (!ORIGIN.test(origin)) {
      throw new Error(`${list}: "${origin}" is not an https origin (https://host[:port]).`);
    }
  }
}

export function contentSecurityPolicy(opts: {
  scriptHashes: string[];
  scriptOrigins: string[];
  connectOrigins: string[];
  mode: CspMode;
}): string {
  checkOrigins('scriptOrigins', opts.scriptOrigins);
  checkOrigins('connectOrigins', opts.connectOrigins);
  for (const hash of opts.scriptHashes) {
    if (!/^'sha256-[A-Za-z0-9+/]+={0,2}'$/.test(hash)) {
      throw new Error(`Not a CSP script hash: ${hash}`);
    }
  }
  const directives = [
    "default-src 'none'",
    ["script-src 'self'", ...opts.scriptHashes, ...opts.scriptOrigins].join(' '),
    "style-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    ["connect-src 'self'", ...opts.connectOrigins].join(' '),
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    // Browsers ignore it in Report-Only and warn in the console, which would break the zero-message gate.
    ...(opts.mode === 'enforce' ? ['upgrade-insecure-requests'] : []),
  ];
  const policy = directives.join('; ');
  if (policy.length > CSP_MAX_LENGTH) {
    throw new Error(
      `The CSP is ${policy.length} characters; CloudFront accepts at most ${CSP_MAX_LENGTH}.`,
    );
  }
  return policy;
}
