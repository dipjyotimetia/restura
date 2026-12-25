// @vitest-environment node

import { parseDeepLink } from '@shared/deep-link';
import { describe, expect, it, vi } from 'vitest';
import { DeepLinkController } from '../lifecycle/deep-link-handler';

function sender(id = 1) {
  return {
    id,
    isDestroyed: () => false,
    send: vi.fn(),
    once: vi.fn(),
  } as unknown as Electron.WebContents;
}

describe('deep-link contract', () => {
  it('accepts only documented actions and query keys', () => {
    expect(parseDeepLink('restura://settings?section=security')).toEqual({
      kind: 'settings',
      section: 'security',
    });
    expect(parseDeepLink('restura://request?id=saved_request-1')).toEqual({
      kind: 'request',
      id: 'saved_request-1',
    });
    expect(parseDeepLink('restura://request?id=one&id=two')).toBeNull();
    expect(parseDeepLink('restura://collection?name=unsafe')).toBeNull();
    expect(parseDeepLink('restura://attacker?id=anything')).toBeNull();
  });

  it('covers every documented action and rejects malformed action variants', () => {
    expect(parseDeepLink('')).toBeNull();
    expect(parseDeepLink('restura://request?id=request_1#fragment')).toBeNull();
    expect(parseDeepLink('restura://environment?id=environment_1')).toEqual({
      kind: 'environment',
      id: 'environment_1',
    });
    expect(parseDeepLink('restura://collection?id=collection_1')).toEqual({
      kind: 'collection',
      id: 'collection_1',
    });
    expect(parseDeepLink('restura://import?format=openapi')).toBeNull();
    expect(
      parseDeepLink('restura://import?url=https%3A%2F%2Fexample.com%2Fcollection.json')
    ).toEqual({
      kind: 'import',
      url: 'https://example.com/collection.json',
    });
    expect(parseDeepLink('restura://settings?section=security&extra=true')).toBeNull();
    expect(parseDeepLink('restura://settings?section=unknown')).toBeNull();
  });

  it.each([
    'restura://import?url=http://169.254.169.254/x',
    'restura://import?url=http://localhost:6443/api',
    'restura://import?url=javascript:alert(1)',
    'restura://import?url=https://user:password@example.com/a.json',
    'restura://import?url=https://example.com/a.json&callback=https://example.com',
  ])('rejects unsafe import source %s', (url) => {
    expect(parseDeepLink(url)).toBeNull();
  });

  it('preserves an allowed public import URL and format', () => {
    expect(
      parseDeepLink('restura://import?url=https%3A%2F%2Fexample.com%2Fapi.yaml&format=openapi')
    ).toEqual({
      kind: 'import',
      url: 'https://example.com/api.yaml',
      format: 'openapi',
    });
  });
});

describe('DeepLinkController', () => {
  it('delivers a link it cannot read, so the user is told, without its text', () => {
    const controller = new DeepLinkController();
    const contents = sender();
    controller.ready(contents);
    controller.receive('restura://bogus?token=abc');
    expect(vi.mocked(contents.send).mock.calls[0]![1]).toEqual({
      kind: 'unreadable',
      deliveryId: expect.any(String),
    });
  });

  it('queues before ready, preserves FIFO, and requires acknowledgement', () => {
    const controller = new DeepLinkController();
    const contents = sender();
    controller.receive('restura://settings?section=security');
    controller.receive('restura://collection?id=collection_1');
    expect(contents.send).not.toHaveBeenCalled();
    controller.ready(contents);
    expect(contents.send).toHaveBeenCalledTimes(1);
    const first = vi.mocked(contents.send).mock.calls[0]![1] as {
      deliveryId: string;
      kind: string;
    };
    expect(first.kind).toBe('settings');
    controller.acknowledge(contents, first.deliveryId);
    expect(contents.send).toHaveBeenCalledTimes(2);
    expect((vi.mocked(contents.send).mock.calls[1]![1] as { kind: string }).kind).toBe(
      'collection'
    );
  });

  it('deduplicates pending links and redelivers an unacknowledged link after readiness returns', () => {
    const controller = new DeepLinkController();
    const first = sender(1);
    // A renderer reload keeps its webContents id.
    const reloaded = sender(1);
    controller.receive('restura://settings?section=data');
    controller.receive('restura://settings?section=data');
    controller.ready(first);
    expect(first.send).toHaveBeenCalledTimes(1);
    controller.ready(reloaded);
    expect(reloaded.send).toHaveBeenCalledTimes(1);
    const firstPayload = vi.mocked(first.send).mock.calls[0]![1];
    const retryPayload = vi.mocked(reloaded.send).mock.calls[0]![1];
    expect(retryPayload).toEqual(firstPayload);
  });

  it('does not send a second copy to a window that opens while the holder is hydrating', () => {
    const controller = new DeepLinkController();
    const holder = sender(1);
    const late = sender(2);
    controller.receive('restura://settings?section=data');
    controller.ready(holder);
    controller.ready(late);
    expect(holder.send).toHaveBeenCalledTimes(1);
    expect(late.send).not.toHaveBeenCalled();

    // A new link queues behind the unacknowledged head; the head is not resent.
    controller.receive('restura://settings?section=security');
    expect(holder.send).toHaveBeenCalledTimes(1);
    expect(late.send).not.toHaveBeenCalled();

    const id = (vi.mocked(holder.send).mock.calls[0]![1] as { deliveryId: string }).deliveryId;
    controller.acknowledge(holder, id);
    const sent = [...vi.mocked(holder.send).mock.calls, ...vi.mocked(late.send).mock.calls];
    expect(sent).toHaveLength(2);
    expect((sent[1]![1] as { section: string }).section).toBe('security');
  });

  it('does not allow another renderer to acknowledge the active item', () => {
    const controller = new DeepLinkController();
    const primary = sender(1);
    const other = sender(2);
    controller.receive('restura://settings?section=data');
    controller.ready(primary);
    const id = (vi.mocked(primary.send).mock.calls[0]![1] as { deliveryId: string }).deliveryId;
    controller.acknowledge(other, id);
    controller.ready(primary);
    expect(primary.send).toHaveBeenCalledTimes(2);
  });

  it('binds one destroyed listener per webContents across renderer reloads', () => {
    const controller = new DeepLinkController();
    const primary = sender(1);
    controller.ready(primary);
    controller.ready(primary);
    controller.ready(primary);
    expect(primary.once).toHaveBeenCalledTimes(1);

    // After destruction the id is forgotten, so a fresh sender rebinds.
    const onDestroyed = vi.mocked(primary.once).mock.calls[0]![1] as () => void;
    onDestroyed();
    const next = sender(1);
    controller.ready(next);
    expect(next.once).toHaveBeenCalledTimes(1);
  });

  it('queues a share link for the renderer review gate without logging its key', () => {
    const key = 'Z'.repeat(43);
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined)
    );
    const controller = new DeepLinkController();
    const contents = sender();
    controller.receive(
      `restura://share?origin=${encodeURIComponent('https://share.example.com')}&id=AbCdEfGhIjKlMnOpQrStUvWx&k=${key}`
    );
    controller.receive(
      `restura://share?origin=${encodeURIComponent('http://share.example.com')}&id=AbCdEfGhIjKlMnOpQrStUvWx&k=${key}`
    );
    controller.ready(contents);
    expect(contents.send).toHaveBeenCalledTimes(1);
    const payload = vi.mocked(contents.send).mock.calls[0]?.[1] as { kind: string; key: string };
    expect(payload.kind).toBe('share');
    expect(payload.key).toBe(key);
    for (const spy of spies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(key);
      spy.mockRestore();
    }
  });

  it.each([
    [
      'share',
      `restura://share?origin=${encodeURIComponent('https://share.example.com')}&id=AbCdEfGhIjKlMnOpQrStUvWx&k=${'Z'.repeat(43)}`,
      'AbCdEfGhIjKlMnOpQrStUvWx',
    ],
    ['collection', 'restura://collection?id=collection_1', 'collection_1'],
    ['environment', 'restura://environment?id=environment_1', 'environment_1'],
    ['request', 'restura://request?id=request_1', 'request_1'],
  ])('keeps the %s target id separate from the delivery id', (kind, url, targetId) => {
    const controller = new DeepLinkController();
    const contents = sender();
    controller.receive(url);
    controller.ready(contents);
    const payload = vi.mocked(contents.send).mock.calls[0]![1] as {
      kind: string;
      id: string;
      deliveryId: string;
    };
    expect(payload.kind).toBe(kind);
    expect(payload.id).toBe(targetId);
    expect(payload.deliveryId).toMatch(/^deep-link-\d+$/);

    // Acknowledging by delivery id clears the fingerprint, so the same link
    // can be received again later.
    controller.acknowledge(contents, payload.deliveryId);
    controller.receive(url);
    expect(contents.send).toHaveBeenCalledTimes(2);
    expect((vi.mocked(contents.send).mock.calls[1]![1] as { id: string }).id).toBe(targetId);
  });
});
