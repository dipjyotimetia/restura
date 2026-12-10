import { describe, expect, it } from 'vitest';
import { updateDismissKey } from '../updateDismissal';

describe('updateDismissKey', () => {
  it('gives an available update and its download one key', () => {
    const available = updateDismissKey({ state: 'available', version: '2.1.0' }, '2.1.0', 0);
    expect(updateDismissKey({ state: 'downloading', percent: 40 }, '2.1.0', 0)).toBe(available);
    expect(updateDismissKey({ state: 'validating', version: '2.1.0' }, '2.1.0', 0)).toBe(available);
  });

  it('changes when a new version arrives', () => {
    expect(updateDismissKey({ state: 'available', version: '2.2.0' }, '2.2.0', 0)).not.toBe(
      updateDismissKey({ state: 'available', version: '2.1.0' }, '2.1.0', 0)
    );
  });

  it('gives every error its own key', () => {
    const err = { state: 'error', phase: 'download', message: 'x' } as const;
    expect(updateDismissKey(err, undefined, 1)).not.toBe(updateDismissKey(err, undefined, 2));
  });
});
