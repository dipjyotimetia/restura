import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { OpenApiGenDialog } from '../OpenApiGenDialog';
import { RedteamGenDialog } from '../RedteamGenDialog';
import { DialogHarness } from './dialogHarness';

describe('AI Lab generator dialogs', () => {
  it('ties every red-team field label to its control', async () => {
    const user = userEvent.setup();
    render(<DialogHarness Dialog={RedteamGenDialog} />);
    await user.click(screen.getByRole('button', { name: 'Open dialog' }));
    expect(screen.getByLabelText('What the prompt does').tagName).toBe('TEXTAREA');
    expect(screen.getByLabelText('Focus')).toHaveAttribute('role', 'combobox');
    expect(screen.getByLabelText('Generate with')).toHaveAttribute('role', 'combobox');
    expect(screen.getByLabelText('Cases')).toHaveAttribute('type', 'number');
  });

  it('ties every OpenAPI field label to its control', async () => {
    const user = userEvent.setup();
    render(<DialogHarness Dialog={OpenApiGenDialog} />);
    await user.click(screen.getByRole('button', { name: 'Open dialog' }));
    expect(screen.getByLabelText('OpenAPI or Swagger spec (JSON)').tagName).toBe('TEXTAREA');
    expect(screen.getByLabelText('Generate with')).toHaveAttribute('role', 'combobox');
    expect(screen.getByLabelText('Cases')).toHaveAttribute('type', 'number');
    expect(screen.getByLabelText('Extra instructions (optional)').tagName).toBe('INPUT');
  });
});
