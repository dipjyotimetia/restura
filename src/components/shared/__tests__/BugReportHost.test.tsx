import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BugReportSubmission } from '@/components/shared/BugReportDialog';
import { BugReportHost, openBugReport } from '@/components/shared/BugReportHost';
import * as client from '@/lib/shared/bug-report-client';
import * as platform from '@/lib/shared/platform';

vi.mock('@/lib/shared/bug-report-client');
vi.mock('sonner', () => ({ toast: { warning: vi.fn() } }));

const screenshot = { imageDataUrl: 'data:image/png;base64,AA' };
const submission = {
  title: 'Broken',
  description: 'd',
  steps: 's',
  expected: 'e',
  actual: 'a',
  screenshot,
} as BugReportSubmission;

// The dialog has its own tests; here only what it is given and what it hands back.
vi.mock('@/components/shared/BugReportDialog', () => ({
  BugReportDialog: (props: Record<string, unknown>) => (
    <div role="dialog" aria-label="Report a bug">
      <p>{String(props.captureError ?? 'captured')}</p>
      <p>{String(props.diagnosticsError ?? 'diagnosed')}</p>
      <button
        type="button"
        onClick={() => void (props.onOpenGitHubDraft as (s: unknown) => void)(submission)}
      >
        Send
      </button>
    </div>
  ),
}));

const show = async () => {
  render(<BugReportHost />);
  expect(screen.queryByRole('dialog')).toBeNull();
  act(openBugReport);
  return screen.findByRole('dialog', { name: 'Report a bug' });
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(platform, 'openExternalUrl').mockResolvedValue();
  vi.mocked(client.captureBugReportScreenshot).mockResolvedValue({ screenshot } as never);
  vi.mocked(client.collectBugReportDiagnostics).mockResolvedValue({ version: '1' } as never);
  vi.mocked(client.copyBugReportScreenshot).mockResolvedValue();
});

describe('BugReportHost', () => {
  it('opens the report with a screenshot and diagnostics, and closes once GitHub has it', async () => {
    const dialog = await show();
    expect(dialog).toHaveTextContent('captured');
    expect(dialog).toHaveTextContent('diagnosed');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(client.copyBugReportScreenshot).toHaveBeenCalledWith(screenshot.imageDataUrl);
    expect(platform.openExternalUrl).toHaveBeenCalledWith(expect.stringContaining('Broken'));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('still opens when neither could be read', async () => {
    vi.mocked(client.captureBugReportScreenshot).mockRejectedValue(new Error('x'));
    vi.mocked(client.collectBugReportDiagnostics).mockRejectedValue(new Error('x'));
    const dialog = await show();
    expect(dialog).toHaveTextContent('Screenshot capture failed.');
    expect(dialog).toHaveTextContent('Diagnostics could not be collected.');
  });

  it.each([
    [new Error('No clipboard.'), 'No clipboard. The issue draft will open without it.'],
    ['odd', 'The screenshot could not be copied.'],
  ])('goes on without the screenshot when it cannot be copied (%s)', async (reason, said) => {
    vi.mocked(client.copyBugReportScreenshot).mockRejectedValue(reason);
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    await show();
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await vi.waitFor(() => expect(platform.openExternalUrl).toHaveBeenCalled());
    expect(vi.mocked(toast.warning).mock.calls.map(([text]) => text)).toEqual([
      said,
      'The issue text could not be copied, but GitHub will still be prefilled.',
    ]);
  });
});
