import { beforeEach, describe, expect, it } from 'vitest';
import { type ShareLinkEntry, useShareLinksStore } from '../useShareLinksStore';

const entry = (id: string, expiresInMs: number): ShareLinkEntry => ({
  id,
  origin: 'https://app.example.com',
  collectionId: 'c1',
  collectionName: 'C',
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
  deleteToken: `del-${id}`,
});

beforeEach(() => {
  useShareLinksStore.setState({ links: [] });
});

describe('useShareLinksStore', () => {
  it('keeps every live link, so none loses its delete token', () => {
    const { add } = useShareLinksStore.getState();
    for (let i = 0; i < 250; i += 1) add(entry(`s${i}`, 86_400_000));

    const { links } = useShareLinksStore.getState();
    expect(links).toHaveLength(250);
    expect(links.at(-1)).toMatchObject({ id: 's0', deleteToken: 'del-s0' });
  });

  it('drops expired links when a new one is added', () => {
    useShareLinksStore.setState({ links: [entry('old', -1000)] });
    useShareLinksStore.getState().add(entry('new', 86_400_000));

    expect(useShareLinksStore.getState().links.map((link) => link.id)).toEqual(['new']);
  });

  it('removes only the link with the same origin and id', () => {
    const other = { ...entry('s1', 86_400_000), origin: 'https://other.example.com' };
    useShareLinksStore.setState({
      links: [entry('s1', 86_400_000), entry('s2', 86_400_000), other],
    });

    useShareLinksStore.getState().remove('https://app.example.com', 's1');

    expect(useShareLinksStore.getState().links.map((link) => [link.origin, link.id])).toEqual([
      ['https://app.example.com', 's2'],
      ['https://other.example.com', 's1'],
    ]);
  });

  it('prunes expired links, keeping the same state when nothing expired', () => {
    useShareLinksStore.setState({ links: [entry('live', 86_400_000), entry('old', -1000)] });
    useShareLinksStore.getState().pruneExpired();
    expect(useShareLinksStore.getState().links.map((link) => link.id)).toEqual(['live']);

    const before = useShareLinksStore.getState().links;
    useShareLinksStore.getState().pruneExpired(Date.now());
    expect(useShareLinksStore.getState().links).toBe(before);
  });
});
