import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const tfFiles = () =>
  readdirSync(new URL('terraform/', root), { recursive: true })
    .map((name) => String(name).replaceAll('\\', '/'))
    .filter((name) => name.endsWith('.tf') && !name.startsWith('.terraform/'))
    .map((name) => 'terraform/' + name);
const allTf = () => tfFiles().map(read).join('\n');

/** The body of the first `<keyword> … {` block, braces balanced. */
function block(source, opener) {
  const start = source.search(opener);
  assert.ok(start >= 0, 'missing block ' + opener);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error('unbalanced block ' + opener);
}

describe('terraform/', () => {
  it('pins Terraform and the Cloudflare provider in one place', () => {
    const cli = read('terraform/.terraform-version').trim();
    assert.match(cli, /^1\.17\.\d+$/);
    const versions = read('terraform/versions.tf');
    assert.match(versions, /^\s*required_version = "~> 1\.17\.0"$/m);
    const provider = block(versions, /^\s*cloudflare = \{/m);
    assert.match(provider, /source\s*= "cloudflare\/cloudflare"/);
    const minor = Number(provider.match(/version\s*= "~> 5\.(\d+)"/)?.[1]);
    assert.ok(Number.isInteger(minor), 'provider constraint is ~> 5.N');
    // Only one file pins versions.
    for (const file of tfFiles().filter((name) => name !== 'terraform/versions.tf')) {
      assert.doesNotMatch(read(file), /required_version|required_providers/, file);
    }

    const lock = block(
      read('terraform/.terraform.lock.hcl'),
      /^provider "registry\.terraform\.io\/cloudflare\/cloudflare" \{/m,
    );
    const [major, lockedMinor] = lock
      .match(/^\s*version\s*= "(\d+)\.(\d+)\.\d+"$/m)
      .slice(1)
      .map(Number);
    assert.ok(major === 5 && lockedMinor >= minor, 'the locked version satisfies ~> 5.' + minor);
    assert.match(lock, new RegExp(`^\\s*constraints = "~> 5\\.${minor}"$`, 'm'));
    assert.ok(
      (lock.match(/"h1:[A-Za-z0-9+/=]+"/g) ?? []).length >= 2,
      'h1 hashes for two platforms',
    );
  });

  it('keeps state remote, locked and encrypted', () => {
    const backend = block(read('terraform/versions.tf'), /backend "s3" \{/);
    assert.match(backend, /^\s*key\s*= "cloudflare\/terraform\.tfstate"$/m);
    assert.match(backend, /^\s*region\s*= "us-east-1"$/m);
    assert.match(backend, /^\s*use_lockfile\s*= true$/m);
    assert.match(backend, /^\s*encrypt\s*= true$/m);
    assert.doesNotMatch(backend, /dynamodb_table|^\s*bucket\s*=/m);
    assert.doesNotMatch(allTf(), /(?<!\d)\d{12}(?!\d)/);
  });

  it('keeps Cloudflare automatic injection off', () => {
    const tf = allTf();
    const site = block(tf, /resource "cloudflare_web_analytics_site" "portfolio" \{/);
    assert.match(site, /^\s*auto_install\s*= false$/m);
    assert.match(site, /^\s*account_id\s*= var\.cloudflare_account_id$/m);
    assert.match(site, /^\s*host\s*= "iwamototech\.ca"$/m);
    // K6: the read API returns no host, so an import plans `null -> host` as an update. Ignoring
    // exactly host keeps auto_install (and every other argument) under review.
    assert.match(site, /^\s*lifecycle \{\r?\n\s*ignore_changes = \[host\]\r?\n\s*\}$/m);
    assert.equal(site.match(/ignore_changes/g).length, 1);
    assert.doesNotMatch(tf, /zone_tag/);
    assert.doesNotMatch(tf, /resource "(cloudflare_dns_record|cloudflare_zone|[\w]+_setting)"/);
    const importBlock = block(tf, /^import \{/m);
    assert.match(importBlock, /^\s*to\s*= cloudflare_web_analytics_site\.portfolio$/m);
    assert.match(
      importBlock,
      /^\s*id\s*= "\$\{var\.cloudflare_account_id\}\/\$\{var\.analytics_site_tag\}"$/m,
    );
  });

  it('commits no account identifier or token', () => {
    const tf = allTf();
    assert.doesNotMatch(tf, /(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/i);
    assert.doesNotMatch(tf, /api_token/);
    const variables = read('terraform/variables.tf');
    for (const name of ['cloudflare_account_id', 'analytics_site_tag']) {
      const variable = block(variables, new RegExp(`variable "${name}" \\{`));
      assert.match(variable, /^\s*type\s*= string$/m, name);
      assert.match(variable, /\^\[0-9a-f\]\{32\}\$/, name);
    }
  });

  it(
    'is watched by Dependabot',
    { skip: !existsSync(new URL('.github/dependabot.yml', root)) },
    () => {
      const source = read('.github/dependabot.yml').replaceAll("'", '"');
      assert.match(
        source,
        /^ {2}- package-ecosystem: "terraform"\r?\n {4}directory: "\/terraform"\r?$/m,
      );
    },
  );
});
