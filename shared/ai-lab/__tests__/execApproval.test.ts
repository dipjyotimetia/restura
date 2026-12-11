import { describe, expect, it, vi } from 'vitest';
import type { ExecResult, RunRequestFn } from '../evalCore';
import { type AskExecApproval, createExecApprovalGate } from '../execApproval';

const OK: ExecResult = { status: 200, statusText: 'OK', body: '{}', latencyMs: 1, ok: true };

function req(method: string, url: string) {
  return { method, url, headers: {}, body: '' };
}

describe('createExecApprovalGate', () => {
  it('asks once per (method, origin) and sends only after approval', async () => {
    const run = vi.fn<RunRequestFn>(async () => OK);
    const ask = vi.fn<AskExecApproval>(async () => 'approved');
    const gated = createExecApprovalGate(run, ask);

    await gated(req('post', 'https://api.example.com/a'));
    await gated(req('POST', 'https://api.example.com/b?x=1'));

    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0]?.[0]).toEqual({
      method: 'POST',
      origin: 'https://api.example.com',
      url: 'https://api.example.com/a',
    });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('lets safe methods reach an approved origin but asks for a new unsafe one', async () => {
    const run = vi.fn<RunRequestFn>(async () => OK);
    const ask = vi.fn<AskExecApproval>(async () => 'approved');
    const gated = createExecApprovalGate(run, ask);

    await gated(req('POST', 'http://localhost:3000/items'));
    await gated(req('GET', 'http://localhost:3000/items'));
    await gated(req('HEAD', 'http://localhost:3000/'));
    expect(ask).toHaveBeenCalledTimes(1);

    await gated(req('DELETE', 'http://localhost:3000/items/1'));
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask.mock.calls[1]?.[0].method).toBe('DELETE');
  });

  it('asks for a GET to an origin not yet approved', async () => {
    const ask = vi.fn<AskExecApproval>(async () => 'approved');
    const gated = createExecApprovalGate(
      vi.fn<RunRequestFn>(async () => OK),
      ask
    );
    await gated(req('GET', 'https://a.example'));
    await gated(req('GET', 'https://b.example'));
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('never sends a denied pair and does not ask again for it', async () => {
    const run = vi.fn<RunRequestFn>(async () => OK);
    const ask = vi.fn<AskExecApproval>(async () => 'denied');
    const gated = createExecApprovalGate(run, ask);

    await expect(gated(req('DELETE', 'http://127.0.0.1:8080/x'))).rejects.toThrow(
      'not approved: DELETE http://127.0.0.1:8080'
    );
    await expect(gated(req('DELETE', 'http://127.0.0.1:8080/y'))).rejects.toThrow();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it('shares one prompt between concurrent cells', async () => {
    const run = vi.fn<RunRequestFn>(async () => OK);
    let approve: (() => void) | undefined;
    const ask = vi.fn<AskExecApproval>(
      () =>
        new Promise((resolve) => {
          approve = () => resolve('approved');
        })
    );
    const gated = createExecApprovalGate(run, ask);
    const first = gated(req('PUT', 'https://api.example.com/1'));
    const second = gated(req('PUT', 'https://api.example.com/2'));
    await Promise.resolve();
    expect(ask).toHaveBeenCalledTimes(1);
    approve?.();
    await Promise.all([first, second]);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('rejects without sending when the run is cancelled while waiting', async () => {
    const run = vi.fn<RunRequestFn>(async () => OK);
    const gated = createExecApprovalGate(run, () => new Promise(() => {}));
    const controller = new AbortController();
    const pending = gated(req('PATCH', 'https://api.example.com/1'), controller.signal);
    controller.abort(new Error('stopped'));
    await expect(pending).rejects.toThrow('stopped');
    expect(run).not.toHaveBeenCalled();
  });

  it('rejects at once, without asking, when the run was already cancelled', async () => {
    const run = vi.fn<RunRequestFn>(async () => OK);
    const ask = vi.fn<AskExecApproval>(async () => 'approved');
    const gated = createExecApprovalGate(run, ask);
    const controller = new AbortController();
    controller.abort(new Error('cancelled before send'));
    await expect(
      gated(req('POST', 'https://api.example.com/1'), controller.signal)
    ).rejects.toThrow('cancelled before send');
    expect(run).not.toHaveBeenCalled();
  });

  it('falls back to a generic abort error when the signal carries no reason', async () => {
    const run = vi.fn<RunRequestFn>(async () => OK);
    const gated = createExecApprovalGate(run, () => new Promise(() => {}));

    const preAborted = { aborted: true, reason: undefined } as unknown as AbortSignal;
    await expect(gated(req('POST', 'https://api.example.com/1'), preAborted)).rejects.toThrow(
      'aborted'
    );

    // A signal that aborts later, again without a reason.
    const target = new EventTarget();
    const lateAbort = Object.assign(target, { aborted: false, reason: undefined });
    const pending = gated(req('POST', 'https://api.example.com/2'), lateAbort as AbortSignal);
    await Promise.resolve();
    target.dispatchEvent(new Event('abort'));
    await expect(pending).rejects.toThrow('aborted');
    expect(run).not.toHaveBeenCalled();
  });

  it('treats a failed prompt as a denial for that cell only and asks again next time', async () => {
    const run = vi.fn<RunRequestFn>(async () => OK);
    const ask = vi
      .fn<AskExecApproval>()
      .mockRejectedValueOnce(new Error('prompt closed'))
      .mockResolvedValueOnce('approved');
    const gated = createExecApprovalGate(run, ask);
    await expect(gated(req('PUT', 'https://api.example.com/1'))).rejects.toThrow('prompt closed');
    await gated(req('PUT', 'https://api.example.com/1'));
    expect(ask).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('refuses a relative or non-URL target', async () => {
    const gated = createExecApprovalGate(
      vi.fn<RunRequestFn>(async () => OK),
      vi.fn<AskExecApproval>(async () => 'approved')
    );
    await expect(gated(req('GET', '/relative'))).rejects.toThrow('not an absolute http(s) URL');
  });
});
