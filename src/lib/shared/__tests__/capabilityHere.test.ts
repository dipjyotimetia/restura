import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/shared/platform', () => ({
  isElectron: vi.fn(() => false),
}));

import { CAPABILITIES, type CapabilityName } from '@/lib/shared/capabilities';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { isElectron } from '@/lib/shared/platform';

describe('hasCapability', () => {
  beforeEach(() => {
    vi.mocked(isElectron).mockReset();
  });

  it('answers from the web column outside Electron (web and self-host)', () => {
    vi.mocked(isElectron).mockReturnValue(false);
    expect(hasCapability('kafka.basic')).toBe(false);
    expect(hasCapability('http.streamingResponse')).toBe(true);
    expect(hasCapability('http.basic')).toBe(true);
  });

  it('answers from the desktop column in Electron', () => {
    vi.mocked(isElectron).mockReturnValue(true);
    expect(hasCapability('kafka.basic')).toBe(true);
    expect(hasCapability('http.streamingResponse')).toBe(false);
    expect(hasCapability('http.basic')).toBe(true);
  });

  it('matches the registry row for every capability on both targets', () => {
    for (const name of Object.keys(CAPABILITIES) as CapabilityName[]) {
      vi.mocked(isElectron).mockReturnValue(false);
      expect(hasCapability(name), `${name} on web`).toBe(CAPABILITIES[name].web);
      vi.mocked(isElectron).mockReturnValue(true);
      expect(hasCapability(name), `${name} on desktop`).toBe(CAPABILITIES[name].desktop);
    }
  });
});
