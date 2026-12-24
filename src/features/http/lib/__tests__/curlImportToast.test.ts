import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseCurlCommand } from '@/features/collections/lib/importers/curl';

const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

import { curlImportToast } from '../curlImportToast';

const paste = (command: string) =>
  curlImportToast(parseCurlCommand(command).result.warnings, vi.fn());

describe('curlImportToast', () => {
  beforeEach(() => vi.clearAllMocks());

  it('just confirms a command that was taken over whole', () => {
    paste("curl 'https://a.test'");
    expect(toast.success).toHaveBeenCalledWith('Imported cURL command', expect.anything());
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('names a file that was not read, keeping Undo', () => {
    paste("curl 'https://a.test' --data-binary @payload.json");
    const [title, options] = toast.warning.mock.calls[0] ?? [];
    expect(title).toBe('Imported cURL command, but not all of it');
    expect(options.description).toContain('Local file "payload.json"');
    expect(options.action.label).toBe('Undo');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('names the first three problems and counts the rest', () => {
    const files = ['a', 'b', 'c', 'd', 'e'].map((name) => `-F ${name}=@${name}.bin`);
    paste(`curl 'https://a.test' ${files.join(' ')}`);
    const { description } = toast.warning.mock.calls[0]?.[1] ?? {};
    expect(description).toContain('"c.bin"');
    expect(description).not.toContain('"d.bin"');
    expect(description).toMatch(/And 2 more\.$/);
  });
});
