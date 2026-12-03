import { describe, expect, it } from 'vitest';
import { experience } from './experience';
import { pages } from './pages';
import { profile } from './profile';
import { projects } from './projects';
import { pageSeo } from './seo';
import { site } from './site';

/** Accented Latin letters decompose (NFD) into a base letter plus a combining mark. */
const ACCENT = /[\u0300-\u036f]/;

/** Every string in a content value, with its path, e.g. `profile.headshot.alt`. */
function strings(value: unknown, path: string): Array<[string, string]> {
  if (typeof value === 'string') return [[path, value]];
  if (Array.isArray(value)) return value.flatMap((item, i) => strings(item, `${path}[${i}]`));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) => strings(item, `${path}.${key}`));
  }
  return [];
}

const content = { site, profile, experience, projects, pages, pageSeo };

describe('content copy', () => {
  // Includes alt text and captions that no route renders yet.
  it('keeps accented letters out of content data', () => {
    const accented = Object.entries(content)
      .flatMap(([name, value]) => strings(value, name))
      .filter(([, text]) => ACCENT.test(text.normalize('NFD')));
    expect(accented).toEqual([]);
  });
});
