import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** One difference between two JSON documents, at a JSON Pointer path. */
export interface TemplateChange {
  op: '+' | '-' | '~';
  path: string;
  before?: unknown;
  after?: unknown;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const pointer = (key: string) => key.replace(/~/g, '~0').replace(/\//g, '~1');

/**
 * Differences between two JSON documents (for example CloudFormation templates). Plain objects
 * recurse; arrays and scalars compare as whole values. Sorted by path.
 */
export function templateDiff(before: unknown, after: unknown): TemplateChange[] {
  const changes: TemplateChange[] = [];
  const walk = (a: unknown, b: unknown, path: string) => {
    if (isPlainObject(a) && isPlainObject(b)) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const child = path + '/' + pointer(key);
        if (!(key in a)) changes.push({ op: '+', path: child, after: b[key] });
        else if (!(key in b)) changes.push({ op: '-', path: child, before: a[key] });
        else walk(a[key], b[key], child);
      }
    } else if (JSON.stringify(a) !== JSON.stringify(b)) {
      changes.push({ op: '~', path, before: a, after: b });
    }
  };
  walk(before, after, '');
  return changes.toSorted((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
}

export function formatChange(change: TemplateChange): string {
  return `${change.op} ${change.path}`;
}

const read = (path: string) => JSON.parse(readFileSync(resolve(path), 'utf8')) as unknown;
const indent = (value: unknown) => JSON.stringify(value, null, 2).replace(/\n/g, '\n    ');

// CLI: tsx scripts/template-diff.ts <before.json> <after.json>
if (require.main === module) {
  const [beforePath, afterPath] = process.argv.slice(2);
  if (!beforePath || !afterPath) {
    console.error('Usage: tsx scripts/template-diff.ts <before.json> <after.json>');
    process.exit(2);
  }
  const changes = templateDiff(read(beforePath), read(afterPath));
  if (!changes.length) console.log('No changes.');
  for (const change of changes) {
    console.log(formatChange(change));
    if ('before' in change) console.log('  before: ' + indent(change.before));
    if ('after' in change) console.log('  after:  ' + indent(change.after));
  }
}
