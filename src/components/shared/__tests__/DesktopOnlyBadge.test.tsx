import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ electron: false, openExternalUrl: vi.fn() }));
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => platform.electron,
  openExternalUrl: platform.openExternalUrl,
}));

import { DESKTOP_RELEASES_URL, DesktopOnlyBadge } from '../DesktopOnlyBadge';

describe('DesktopOnlyBadge', () => {
  beforeEach(() => {
    platform.electron = false;
    platform.openExternalUrl.mockReset();
  });

  it('gives the reason and the download link to a keyboard user', async () => {
    const user = userEvent.setup();
    render(<DesktopOnlyBadge title="Browsers cannot use a proxy." />);
    const badge = screen.getByRole('button', { name: 'Desktop only feature' });
    expect(badge).toHaveAttribute('aria-description', 'Browsers cannot use a proxy.');
    badge.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByText('Browsers cannot use a proxy.')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Download desktop app' });
    await user.tab();
    expect(link).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(platform.openExternalUrl).toHaveBeenCalledWith(DESKTOP_RELEASES_URL);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('link')).toBeNull();
    expect(badge).toHaveFocus();
  });

  it('opens on hover without taking the focus, and closes after the pointer leaves', async () => {
    const user = userEvent.setup();
    render(
      <>
        <input aria-label="Host" />
        <DesktopOnlyBadge title="Why" />
      </>
    );
    const field = screen.getByLabelText('Host');
    field.focus();
    const badge = screen.getByRole('button', { name: 'Desktop only feature' });
    await user.hover(badge);
    expect(screen.getByRole('link', { name: 'Download desktop app' })).toBeInTheDocument();
    expect(field).toHaveFocus();
    await user.unhover(badge);
    await waitFor(() => expect(screen.queryByRole('link')).toBeNull());
    expect(field).toHaveFocus();
  });

  it('renders nothing on desktop', () => {
    platform.electron = true;
    const { container } = render(<DesktopOnlyBadge />);
    expect(container).toBeEmptyDOMElement();
  });
});
