/** #1059 — "Remove uploaded schema" in the gRPC schema upload menu. */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import GrpcProtoUploader from '../GrpcProtoUploader';

function renderUploader(protoFileName: string | null, onClear = vi.fn()) {
  render(
    <GrpcProtoUploader
      protoFileName={protoFileName}
      onSchemaLoaded={vi.fn()}
      onServiceChange={vi.fn()}
      onMethodChange={vi.fn()}
      onMethodTypeChange={vi.fn()}
      onClear={onClear}
    />
  );
  return onClear;
}

describe('GrpcProtoUploader clear action', () => {
  it('offers no Remove item while nothing is uploaded', async () => {
    const user = userEvent.setup();
    renderUploader(null);
    await user.click(screen.getByRole('button', { name: /upload \.proto/i }));
    expect(await screen.findAllByRole('menuitem')).toHaveLength(2);
    expect(screen.queryByRole('menuitem', { name: /remove/i })).toBeNull();
  });

  it('clears the upload only after confirmation', async () => {
    const user = userEvent.setup();
    const onClear = renderUploader('demo.proto');
    await user.click(screen.getByRole('button', { name: /demo\.proto/i }));
    await user.click(await screen.findByRole('menuitem', { name: /remove uploaded schema/i }));

    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('demo.proto');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClear).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /demo\.proto/i }));
    await user.click(await screen.findByRole('menuitem', { name: /remove uploaded schema/i }));
    await user.click(await screen.findByRole('button', { name: 'Remove schema' }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });
});
