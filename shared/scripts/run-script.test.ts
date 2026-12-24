import { describe, expect, it } from 'vitest';
import { runScriptInProcess } from './run-script';

describe('runScriptInProcess', () => {
  it('runs nothing after a cancel, and drops the result of a script cancelled meanwhile', async () => {
    const stop = new AbortController();
    const seen: string[] = [];
    const run = (url: string) =>
      runScriptInProcess({
        options: {
          host: {
            sendRequest: async (input) => {
              seen.push(input.url);
              stop.abort(new Error('cancelled'));
              throw new Error('gone');
            },
          },
        },
        script: `pm.sendRequest('${url}').catch(() => {})`,
        context: {},
        signal: stop.signal,
      });
    await expect(run('first')).rejects.toThrow('cancelled');
    await expect(run('second')).rejects.toThrow('cancelled');
    expect(seen).toEqual(['first']);
  });
});
