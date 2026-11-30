import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { THEME_STORAGE_KEY } from '../../lib/theme';
import { renderRoute } from '../../test/renderRoute';

const html = document.documentElement;

async function themeButtons() {
  const group = await screen.findByRole('group', { name: 'Color theme' });
  return {
    light: within(group).getByRole('button', { name: 'Light theme' }),
    dark: within(group).getByRole('button', { name: 'Dark theme' }),
    system: within(group).getByRole('button', { name: 'System theme' }),
  };
}

describe('Theme toggle', () => {
  it('follows the system theme by default', async () => {
    vi.mocked(window.matchMedia).mockImplementation(
      (query) =>
        ({
          matches: query.includes('dark'),
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }) as unknown as MediaQueryList,
    );
    renderRoute('/about');
    const { system } = await themeButtons();
    expect(system).toHaveAttribute('aria-pressed', 'true');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it('switches theme, applies the dark class and persists the choice', async () => {
    const user = userEvent.setup();
    renderRoute('/about');
    const { dark, light, system } = await themeButtons();

    await user.click(dark);
    expect(dark).toHaveAttribute('aria-pressed', 'true');
    expect(html).toHaveClass('dark');
    expect(html.style.colorScheme).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    await user.click(light);
    expect(html).not.toHaveClass('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');

    await user.click(system);
    expect(system).toHaveAttribute('aria-pressed', 'true');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it('restores the persisted preference on the next visit', async () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    renderRoute('/about');
    const { dark } = await themeButtons();
    expect(dark).toHaveAttribute('aria-pressed', 'true');
  });
});
