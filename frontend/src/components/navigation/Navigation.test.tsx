import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { experience } from '../../content/experience';
import { renderRoute } from '../../test/renderRoute';

describe('Navigation', () => {
  it('redirects / to /about and marks About as current', async () => {
    const { router } = renderRoute('/');
    const nav = await screen.findByRole('navigation', { name: 'Primary' });
    expect(router.state.location.pathname).toBe('/about');
    expect(within(nav).getByRole('link', { name: 'About' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('shows section anchors for the current page and navigates between pages', async () => {
    const user = userEvent.setup();
    const { router } = renderRoute('/about');
    const nav = await screen.findByRole('navigation', { name: 'Primary' });

    await user.click(within(nav).getByRole('link', { name: 'Experience' }));
    expect(router.state.location.pathname).toBe('/experience');

    const sections = within(nav).getByRole('list', { name: 'Experience sections' });
    const first = experience[0];
    expect(within(sections).getByRole('link', { name: first.company })).toHaveAttribute(
      'href',
      `/experience#${first.id}`,
    );
  });

  it('marks the hash target section as current and scrolls to it on deep links', async () => {
    const target = experience[1];
    renderRoute(`/experience#${target.id}`);
    const nav = await screen.findByRole('navigation', { name: 'Primary' });

    const sections = within(nav).getByRole('list', { name: 'Experience sections' });
    expect(within(sections).getByRole('link', { name: target.company })).toHaveAttribute(
      'aria-current',
      'location',
    );
    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
  });

  it('renders the not-found page for unknown routes', async () => {
    renderRoute('/nope');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  });
});
