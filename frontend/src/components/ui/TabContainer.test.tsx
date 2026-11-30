import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { TabContainer, type TabItem } from './TabContainer';

const tabs: TabItem[] = [
  { id: 'a', label: 'Alpha', content: 'Alpha panel' },
  { id: 'b', label: 'Beta', content: 'Beta panel' },
  { id: 'c', label: 'Gamma', content: 'Gamma panel' },
];

describe('TabContainer', () => {
  it('selects the focused tab automatically by default', async () => {
    const user = userEvent.setup();
    render(<TabContainer tabs={tabs} label="Greek" />);

    await user.click(screen.getByRole('tab', { name: 'Alpha' }));
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Beta' })).toHaveFocus();
    expect(screen.getByRole('tab', { name: 'Beta' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Beta panel');
  });

  it('only moves focus with arrow keys in manual mode; Enter/Space activate', async () => {
    const user = userEvent.setup();
    render(<TabContainer tabs={tabs} label="Greek" activation="manual" />);

    await user.click(screen.getByRole('tab', { name: 'Alpha' }));
    await user.keyboard('{ArrowLeft}');
    const gamma = screen.getByRole('tab', { name: 'Gamma' });
    expect(gamma).toHaveFocus();
    expect(gamma).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Alpha panel');

    await user.keyboard('{Enter}');
    expect(gamma).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Gamma panel');

    await user.keyboard('{Home} ');
    expect(screen.getByRole('tab', { name: 'Alpha' })).toHaveAttribute('aria-selected', 'true');
  });
});
