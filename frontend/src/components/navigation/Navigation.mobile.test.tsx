import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderRoute } from '../../test/renderRoute';

// jsdom ignores CSS, so both the desktop link row and the mobile menu are "rendered"; the mobile
// panel is the element controlled by the menu button.
async function setup() {
  const user = userEvent.setup();
  const result = renderRoute('/about');
  const button = await screen.findByRole('button', { name: 'Menu' });
  const panel = () => document.getElementById(button.getAttribute('aria-controls')!)!;
  return { user, button, panel, ...result };
}

describe('Mobile navigation menu', () => {
  it('toggles a disclosure panel with aria-expanded', async () => {
    const { user, button, panel } = await setup();
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(panel()).not.toBeVisible();

    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(panel()).toBeVisible();
    expect(within(panel()).getAllByRole('link')).toHaveLength(4);

    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes on Escape and returns focus to the menu button', async () => {
    const { user, button, panel } = await setup();
    await user.click(button);
    within(panel()).getByRole('link', { name: 'Projects' }).focus();

    await user.keyboard('{Escape}');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
  });

  it('closes after navigating', async () => {
    const { user, button, panel, router } = await setup();
    await user.click(button);
    await user.click(within(panel()).getByRole('link', { name: 'Experience' }));

    expect(router.state.location.pathname).toBe('/experience');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(panel()).not.toBeVisible();
  });
});

describe('Focus management on route change', () => {
  it('moves focus to the new page heading after client-side navigation', async () => {
    const user = userEvent.setup();
    renderRoute('/about');
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    // First load does not steal focus.
    expect(document.body).toHaveFocus();

    await user.click(within(nav).getAllByRole('link', { name: 'Experience' })[0]);
    expect(screen.getByRole('heading', { level: 1, name: 'Work Experience' })).toHaveFocus();
  });

  it('keeps focus in place for same-page section links', async () => {
    const user = userEvent.setup();
    renderRoute('/about');
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    const sections = within(nav).getByRole('list', { name: 'About sections' });
    const link = within(sections).getByRole('link', { name: 'Skills' });

    await user.click(link);
    expect(link).toHaveFocus();
  });
});
