import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HelpTip } from '../HelpTip';

describe('HelpTip', () => {
  it('names what it explains and keeps the text off the page until opened', () => {
    render(<HelpTip label="Proxy type">System uses the settings of your computer.</HelpTip>);
    expect(screen.getByRole('button', { name: 'About Proxy type' })).toBeInTheDocument();
    expect(screen.queryByText(/settings of your computer/)).toBeNull();
  });

  it('opens on keyboard focus', async () => {
    render(<HelpTip label="Proxy type">System uses the settings of your computer.</HelpTip>);
    fireEvent.focus(screen.getByRole('button'));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('settings of your computer');
  });

  it('opens on a tap, which has no hover or focus of its own', async () => {
    render(<HelpTip label="Proxy type">System uses the settings of your computer.</HelpTip>);
    const button = screen.getByRole('button');
    fireEvent.pointerDown(button, { pointerType: 'touch' });
    fireEvent.click(button);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('settings of your computer');
  });
});
