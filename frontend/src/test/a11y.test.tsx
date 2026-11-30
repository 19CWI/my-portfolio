import { screen } from '@testing-library/react';
import axe from 'axe-core';
import { beforeAll, describe, expect, it } from 'vitest';
import { renderRoute } from './renderRoute';

/*
 * Automated axe-core audit of every route, in both themes.
 * jsdom has no layout or CSS engine, so `color-contrast` cannot be computed here; contrast is
 * guaranteed by the token choices in `src/index.css` (all text pairs ≥ 4.5:1) instead.
 */
const ROUTES: Array<[path: string, heading: string]> = [
  ['/about', 'About'],
  ['/experience', 'Work Experience'],
  ['/projects', 'Personal Projects'],
  ['/contact', 'Contact'],
  ['/does-not-exist', 'Page not found'],
];

beforeAll(() => {
  // index.html sets this; the jsdom document starts without it.
  document.documentElement.lang = 'en';
  // Page-level rules (landmark-one-main, page-has-heading-one) call this; jsdom lacks it.
  document.elementFromPoint ??= () => null;
});

function formatViolations(violations: axe.Result[]): string {
  return violations
    .map((v) => `${v.id}: ${v.help}\n${v.nodes.map((n) => `  ${n.target.join(' ')}`).join('\n')}`)
    .join('\n');
}

describe.each(['light', 'dark'] as const)('accessibility (%s theme)', (theme) => {
  it.each(ROUTES)('%s has no axe violations', async (path, heading) => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    renderRoute(path);
    await screen.findByRole('heading', { level: 1, name: new RegExp(heading) });

    const { violations, incomplete } = await axe.run(document, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(formatViolations(violations)).toBe('');
    // Rules that crashed (unsupported jsdom API) or need review would otherwise pass silently.
    expect(incomplete.map((r) => r.id)).toEqual([]);
  });
});
