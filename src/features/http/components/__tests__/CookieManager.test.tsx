import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CookieManagerHost } from '@/features/http/components/CookieManager/CookieManagerHost';
import { CookiesButton } from '@/features/http/components/CookieManager/CookiesButton';
import type { CookieItem } from '@/features/http/lib/cookieJar';
import { useCookieStore } from '@/features/http/store/useCookieStore';
import { readActiveHttpRequest } from '@/store/selectors';
import { useRequestStore } from '@/store/useRequestStore';
import { useSettingsStore } from '@/store/useSettingsStore';

const platform = vi.hoisted(() => ({ electron: true }));
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => platform.electron,
}));

const FUTURE = '2099-01-01T00:00:00.000Z';
const PAST = '2020-01-01T00:00:00.000Z';

function cookie(key: string, over: Partial<CookieItem> = {}): CookieItem {
  return {
    id: key,
    key,
    value: `value-of-${key}`,
    domain: 'example.com',
    path: '/',
    secure: false,
    httpOnly: false,
    hostOnly: true,
    ...over,
  };
}

const jar = () => useCookieStore.getState().cookies;
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const field = (name: string) => screen.getByLabelText(name, { selector: 'input' });
const listed = () =>
  screen.queryAllByRole('button', { name: /^Delete cookie / }).map((b) => b.ariaLabel?.slice(14));

/** Open a request in the active tab, or a tab that does not use the jar. */
function openRequest(url: string, extra: Record<string, unknown> = {}) {
  useRequestStore.getState().createNewRequest('http');
  const request = readActiveHttpRequest();
  if (!request) throw new Error('no request');
  useRequestStore.getState().updateRequest({ url, ...extra });
}

async function openDialog(cookies: CookieItem[] = []) {
  useCookieStore.setState({ cookies });
  const user = userEvent.setup();
  render(
    <>
      <CookiesButton />
      <CookieManagerHost />
    </>
  );
  await user.click(button(/^Cookies/));
  await screen.findByRole('dialog', { name: 'Cookies' });
  return user;
}

beforeEach(() => {
  platform.electron = true;
  useSettingsStore.getState().updateSettings({ disableCookieJar: false });
  openRequest('https://example.com/app');
});

describe('Cookies dialog', () => {
  it('explains an empty jar and adds the first cookie, for the open request’s host', async () => {
    const user = await openDialog();
    expect(screen.getByRole('heading', { name: 'No cookies stored' })).toBeInTheDocument();
    await user.click(button('Add cookie'));
    expect(field('Name')).toHaveFocus();
    expect(field('Domain')).toHaveValue('example.com');
    await user.type(field('Name'), 'sid');
    await user.type(field('Value'), 'abc{Enter}');
    expect(jar()).toMatchObject([{ key: 'sid', value: 'abc', domain: 'example.com' }]);
    expect(screen.getByText('Saved sid.')).toBeInTheDocument();
    expect(button('Edit cookie sid')).toHaveFocus();
  });

  it('shows what the request sends and why the rest of the site’s cookies stay', async () => {
    const user = await openDialog([
      cookie('sent', { hostOnly: false, httpOnly: true, secure: true }),
      cookie('admin', { path: '/admin', expires: FUTURE }),
      cookie('other', { domain: 'other.org' }),
    ]);
    const sent = screen.getByRole('region', { name: 'Sent to example.com (1)' });
    expect(sent).toHaveTextContent(/sentSecureHttpOnlyAnd subdomains/);
    expect(sent).toHaveTextContent('Session (gone after a restart)');
    const kept = screen.getByRole('region', { name: 'Not sent (1)' });
    expect(kept).toHaveTextContent('Not sent: it is only for paths under /admin');
    expect(kept).toHaveTextContent(/Expires .*2099|Expires .*2098/);
    expect(screen.queryByText('value-of-sent')).not.toBeInTheDocument();
    await user.click(button('Show value of sent'));
    expect(screen.getByText('value-of-sent')).toBeInTheDocument();
    await user.click(button('Hide value of sent'));
    expect(screen.queryByText('value-of-sent')).not.toBeInTheDocument();
  });

  it('says so when the URL can’t be read, and when a script may change the cookies', async () => {
    openRequest('https://{{nowhere}}/x');
    const user = await openDialog([cookie('a')]);
    expect(screen.getByText(/Can’t tell which cookies are sent/)).toHaveTextContent('{{nowhere}}');
    expect(button(/^This request/)).toHaveTextContent('No valid URL yet');
    await user.click(button('Add cookie'));
    expect(field('Domain')).toHaveValue('');
  });

  it('notes a pre-request script and a request that sends nothing', async () => {
    openRequest('https://nothing.test/', { preRequestScript: 'pm.cookies' });
    await openDialog([cookie('a')]);
    expect(screen.getByText('No stored cookie goes with this request.')).toBeInTheDocument();
    expect(screen.getByText(/pre-request script can still change/)).toBeInTheDocument();
  });

  it('says when the jar is off', async () => {
    useSettingsStore.getState().updateSettings({ disableCookieJar: true });
    const user = await openDialog([cookie('a')]);
    expect(screen.getByTitle('The cookie jar is off for this request')).toBeInTheDocument();
    expect(screen.getByText(/The cookie jar is off for this request, so/)).toBeInTheDocument();
    expect(screen.getByText(/Not sent: the cookie jar is off/)).toBeInTheDocument();
    await user.click(button('Delete cookie a'));
    expect(screen.getByText(/cookies its responses set are not kept/)).toBeInTheDocument();
  });

  it('groups by domain, narrows to one, and searches names, domains and paths', async () => {
    const user = await openDialog([
      cookie('b10'),
      cookie('b2'),
      cookie('z', { domain: 'other.org', path: '/deep' }),
      cookie('empty', { value: '', domain: 'other.org' }),
    ]);
    await user.click(button(/^All cookies/));
    expect(listed()).toEqual(['b2', 'b10', 'empty', 'z']);
    expect(screen.getByText('empty', { selector: 'em' })).toBeInTheDocument();
    await user.click(button(/^other\.org/));
    expect(listed()).toEqual(['empty', 'z']);
    expect(button(/^other\.org/)).toHaveAttribute('aria-current', 'true');
    await user.click(button(/^This request/));
    const search = screen.getByRole('textbox', { name: 'Search cookies' });
    await user.type(search, 'DEEP');
    expect(listed()).toEqual(['z']);
    expect(button(/^All cookies/)).toHaveTextContent('1 of 4 cookies');
    // A value is never searched: it would be a way to guess it.
    await user.clear(search);
    await user.type(search, 'value-of');
    expect(screen.getByText(/matches “value-of”/)).toBeInTheDocument();
    // A cookie saved from here is shown, not hidden by the search.
    await user.click(button('Add cookie'));
    await user.type(field('Name'), 'fresh{Enter}');
    expect(search).toHaveValue('');
    expect(listed()).toContain('fresh');
  });

  it('edits a cookie, and says when saving replaces another one', async () => {
    const user = await openDialog([cookie('a', { expires: FUTURE }), cookie('b')]);
    await user.click(button('Edit cookie b'));
    expect(field('Value')).toHaveAttribute('type', 'password');
    await user.click(button('Show value'));
    expect(field('Value')).toHaveValue('value-of-b');
    await user.click(button('Hide value'));
    await user.clear(field('Name'));
    await user.type(field('Name'), 'a');
    expect(screen.getByText(/already has a a cookie for \/\. Saving replaces it/)).toBeVisible();
    await user.click(button('Save cookie'));
    expect(jar()).toMatchObject([{ id: 'b', key: 'a', value: 'value-of-b' }]);
    expect(screen.getByText(/It replaced the earlier cookie/)).toBeInTheDocument();
  });

  it('shows errors on save, goes to the first one, and clears them as they are fixed', async () => {
    const user = await openDialog([cookie('a')]);
    await user.click(button('Add cookie'));
    expect(screen.queryByText('Enter a name.')).not.toBeInTheDocument();
    await user.type(field('Name'), 'ok');
    await user.clear(field('Domain'));
    await user.type(field('Domain'), 'co.uk');
    await user.click(screen.getByRole('radio', { name: 'On a date' }));
    await user.clear(field('Expiry date and time'));
    await user.click(button('Save cookie'));
    expect(field('Domain')).toHaveFocus();
    expect(field('Domain')).toHaveAccessibleDescription(/public suffix/);
    expect(field('Expiry date and time')).toHaveAccessibleDescription(/Enter a date/);
    // The leading dot is how browsers write "and subdomains".
    await user.clear(field('Domain'));
    await user.type(field('Domain'), '.example.com');
    expect(screen.getByRole('radio', { name: 'And its subdomains' })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: 'This host only' }));
    await user.click(screen.getByRole('radio', { name: 'Session' }));
    await user.click(screen.getByRole('switch', { name: 'Secure' }));
    await user.click(screen.getByRole('switch', { name: 'HttpOnly' }));
    await user.clear(field('Path'));
    await user.type(field('Path'), '/x');
    await user.click(button('Save cookie'));
    expect(jar()[1]).toMatchObject({ path: '/x', hostOnly: true, secure: true, httpOnly: true });
  });

  it('reads a pasted Set-Cookie line, and leaves other pastes alone', async () => {
    const user = await openDialog([cookie('a')]);
    await user.click(button('Add cookie'));
    await user.paste('plain');
    expect(field('Name')).toHaveValue('plain');
    await user.paste('Set-Cookie: sid=1; Domain=other.org; Path=/p');
    expect(field('Name')).toHaveValue('sid');
    expect(field('Name')).toHaveAccessibleDescription('Filled in sid from the pasted line.');
    await user.paste('Cookie: x=1; y=2');
    expect(field('Name')).toHaveAccessibleDescription(/Not read from the line: y/);
    await user.paste('Set-Cookie: sid=1; Domain=other.org');
    await user.click(button('Save cookie'));
    // Another site than the open request's: its own list is shown.
    expect(screen.getByRole('heading', { name: 'other.org' })).toBeInTheDocument();
    expect(button('Edit cookie sid')).toHaveFocus();
  });

  it('leaves the form with Escape first, then the dialog, and gives the focus back', async () => {
    const user = await openDialog([cookie('a')]);
    await user.click(button('Edit cookie a'));
    await user.keyboard('{Escape}');
    expect(button('Edit cookie a')).toHaveFocus();
    await user.click(button('Add cookie'));
    await user.click(button('Back to the cookies'));
    expect(button('Add cookie')).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(button(/^Cookies, 1 sent/)).toHaveFocus());
  });

  it('deletes with the keyboard moving along the list, and undoes the last delete', async () => {
    const user = await openDialog([cookie('a'), cookie('b')]);
    await user.click(button('Delete cookie a'));
    expect(button('Delete cookie b')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(jar()).toEqual([]);
    expect(button('Undo')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(jar().map((c) => c.key)).toEqual(['b']);
    expect(screen.getByText('Put back.')).toBeInTheDocument();
  });

  it('clears a domain, the expired ones, and (after asking) everything', async () => {
    const user = await openDialog([
      cookie('a'),
      cookie('old', { expires: PAST }),
      cookie('older', { expires: PAST }),
      cookie('z', { domain: 'other.org' }),
      cookie('y', { domain: 'third.org' }),
    ]);
    await user.click(button('Clear expired (2)'));
    expect(screen.getByText('Deleted 2 expired cookies.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Clear expired/ })).not.toBeInTheDocument();

    await user.click(button(/^other\.org/));
    await user.click(button('Clear domain'));
    expect(jar().map((c) => c.key)).toEqual(['a', 'y']);
    expect(screen.getByRole('heading', { name: 'All cookies' })).toBeInTheDocument();

    await user.click(button('Clear all…'));
    const ask = screen.getByRole('alertdialog');
    expect(ask).toHaveTextContent('This deletes 2 cookies from every domain');
    await user.click(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(jar()).toHaveLength(2);
    await waitFor(() => expect(button('Clear all…')).toHaveFocus());
    await user.click(button('Clear all…'));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear all' })
    );
    expect(jar()).toEqual([]);
    await user.click(button('Undo'));
    expect(jar()).toHaveLength(2);
  });

  it('notices a cookie expiring while it is open', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      const soon = new Date(Date.now() + 2000).toISOString();
      await openDialog([cookie('a', { expires: soon })]);
      expect(screen.queryByRole('button', { name: /Clear expired/ })).not.toBeInTheDocument();
      act(() => vi.advanceTimersByTime(5000));
      expect(button('Clear expired (1)')).toBeInTheDocument();
      expect(screen.getByText(/Not sent: it has expired/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('copies a cookie, and stays quiet when the clipboard is denied', async () => {
    const user = await openDialog([cookie('a')]);
    await user.click(button('Copy cookie a'));
    await expect(navigator.clipboard.readText()).resolves.toBe('a=value-of-a');
    expect(button('Copied a')).toBeInTheDocument();
    await waitFor(() => button('Copy cookie a'), { timeout: 2500 });
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'));
    await user.click(button('Copy cookie a'));
    expect(button('Copy cookie a')).toBeInTheDocument();
  });

  it('on the web, says that the jar lasts until the page closes', async () => {
    platform.electron = false;
    await openDialog([cookie('a')]);
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/Kept in memory only/);
    expect(screen.getByText('Session')).toBeInTheDocument();
  });

  it('has no request view on a tab that does not use the jar', async () => {
    useRequestStore.getState().createNewRequest('grpc');
    await openDialog([cookie('a')]);
    expect(screen.queryByRole('button', { name: /^This request/ })).not.toBeInTheDocument();
    expect(listed()).toEqual(['a']);
  });
});
