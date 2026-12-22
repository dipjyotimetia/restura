import { beforeEach, describe, expect, it, vi } from 'vitest';
import { diskEntryToHttpRequest } from '@/store/useConsoleStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { HttpRequest } from '@/types';
import { openHttpDraft } from '../openDraft';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const active = () => {
  const { tabs, activeTabId } = useRequestStore.getState();
  return tabs.find((tab) => tab.id === activeTabId)!;
};
const draft = () => diskEntryToHttpRequest('GET', 'https://api.test/items?page=2&sort=asc');

describe('openHttpDraft', () => {
  beforeEach(() => {
    useRequestStore.setState({ tabs: [], activeTabId: null });
    useRequestStore
      .getState()
      .openTab(diskEntryToHttpRequest('POST', 'https://mine.test/'), { switchTo: true });
  });

  it('opens a new tab and leaves the active request alone', () => {
    const before = active().id;
    openHttpDraft(draft());
    expect(useRequestStore.getState().tabs).toHaveLength(2);
    const mine = useRequestStore.getState().tabs.find((tab) => tab.id === before);
    expect((mine?.request as HttpRequest).url).toBe('https://mine.test/');
  });

  it('puts the query string in the parameter rows', () => {
    openHttpDraft(draft());
    const request = active().request as HttpRequest;
    expect(request.url).toBe('https://api.test/items');
    expect(request.params.map(({ key, value }) => [key, value])).toEqual([
      ['page', '2'],
      ['sort', 'asc'],
    ]);
  });

  it('replaces the active HTTP request only when asked to', () => {
    openHttpDraft(draft(), 'current-tab');
    expect(useRequestStore.getState().tabs).toHaveLength(1);
    expect((active().request as HttpRequest).url).toBe('https://api.test/items');
  });

  it('switches a masked query parameter off instead of sending the mask', () => {
    openHttpDraft(diskEntryToHttpRequest('GET', 'https://api.test/items?api_key=abc123&page=2'));
    const { params } = active().request as HttpRequest;
    expect(params.map(({ key, enabled }) => [key, enabled])).toEqual([
      ['api_key', false],
      ['page', true],
    ]);
  });

  it('switches off a parameter whose name was the secret', () => {
    openHttpDraft({ ...draft(), url: 'https://api.test/x?%5BREDACTED%5D=' });
    expect((active().request as HttpRequest).params.map((row) => row.enabled)).toEqual([false]);
  });
});
