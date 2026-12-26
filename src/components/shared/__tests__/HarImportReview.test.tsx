import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { parseHarImport } from '@/features/collections/lib/importers';
import { HarImportReview } from '../HarImportReview';

const upload = (name: string) => ({
  startedDateTime: '2026-01-01T00:00:00.000Z',
  request: {
    method: 'POST',
    url: `https://api.test/${name}`,
    headers: [],
    postData: {
      mimeType: 'multipart/form-data; boundary=X',
      text: `--X\r\nContent-Disposition: form-data; name="doc"; filename="${name}"\r\n\r\n\r\n--X--\r\n`,
    },
  },
  response: { status: 200, headers: [], content: {} },
});

const show = (count: number) =>
  render(
    <HarImportReview
      preview={parseHarImport(
        JSON.stringify({
          log: {
            version: '1.2',
            entries: Array.from({ length: count }, (_, i) => upload(`f${i}.pdf`)),
          },
        })
      )}
      selectedEntries={new Set()}
      selectedEnvironments={new Set()}
      onSelectAll={vi.fn()}
      onSelectNone={vi.fn()}
      onToggleEntry={vi.fn()}
      onToggleEnvironment={vi.fn()}
      onChooseAnotherFile={vi.fn()}
      onConfirm={vi.fn()}
    />
  );

describe('HAR review', () => {
  it('names each file whose contents the capture leaves out', () => {
    show(1);
    expect(screen.getByText(/the file "f0\.pdf" was captured without its contents/)).toBeTruthy();
    expect(screen.queryByText(/^and /)).toBeNull();
  });

  it('counts the warnings it does not list', () => {
    show(52);
    expect(screen.getByText('and 2 more')).toBeTruthy();
  });

  it('lists the first requests of a long capture and the rest on demand', async () => {
    show(25);
    // Group heads apart, every request has one checkbox.
    expect(screen.getAllByRole('checkbox', { name: /^Select / })).toHaveLength(20);
    await userEvent.click(screen.getByRole('button', { name: 'Show 5 more' }));
    expect(screen.getAllByRole('checkbox', { name: /^Select / })).toHaveLength(25);
  });
});
