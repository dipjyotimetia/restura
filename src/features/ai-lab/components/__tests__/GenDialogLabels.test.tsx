import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { OpenApiGenDialog } from '../OpenApiGenDialog';
import { RedteamGenDialog } from '../RedteamGenDialog';

describe('AI Lab generator dialogs', () => {
  it('ties every red-team field label to its control', async () => {
    const user = userEvent.setup();
    render(<RedteamGenDialog />);
    await user.click(screen.getByRole('button', { name: /Red-team/ }));
    expect(screen.getByLabelText('System under test').tagName).toBe('TEXTAREA');
    expect(screen.getByLabelText('Focus')).toHaveAttribute('role', 'combobox');
    expect(screen.getByLabelText('Generate with')).toHaveAttribute('role', 'combobox');
    expect(screen.getByLabelText('# cases')).toHaveAttribute('type', 'number');
  });

  it('ties every OpenAPI field label to its control', async () => {
    const user = userEvent.setup();
    render(<OpenApiGenDialog />);
    await user.click(screen.getByRole('button', { name: /OpenAPI/ }));
    expect(screen.getByLabelText('OpenAPI spec (JSON)').tagName).toBe('TEXTAREA');
    expect(screen.getByLabelText('Generate with')).toHaveAttribute('role', 'combobox');
    expect(screen.getByLabelText('# cases')).toHaveAttribute('type', 'number');
    expect(screen.getByLabelText('Extra instructions (optional)').tagName).toBe('INPUT');
  });
});
