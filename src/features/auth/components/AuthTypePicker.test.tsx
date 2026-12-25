import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AuthTypePicker } from './AuthTypePicker';

const groups = [
  {
    label: 'Common',
    options: [
      { value: 'none' as const, label: 'No Auth' },
      { value: 'bearer' as const, label: 'Bearer' },
    ],
  },
];

describe('AuthTypePicker', () => {
  it('marks the current type pressed and switches type, keeping other auth fields', () => {
    const onChange = vi.fn();
    const auth = { type: 'none' as const, bearer: { token: 'kept' } };
    render(
      <AuthTypePicker
        request={{ id: 'g', auth }}
        groups={groups}
        onChange={onChange}
        ariaLabel="Auth type"
      />
    );
    const group = screen.getByRole('group', { name: 'Auth type' });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'No Auth' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Bearer' }));
    expect(onChange).toHaveBeenCalledWith({ type: 'bearer', bearer: { token: 'kept' } });
    // Remembered, so that a collection it is saved into later does not lend it a credential.
    fireEvent.click(screen.getByRole('button', { name: 'No Auth' }));
    expect(onChange).toHaveBeenLastCalledWith({ ...auth, inherit: false });
  });

  const names = () => screen.getAllByRole('button').map((button) => button.textContent);
  const pressed = () =>
    screen.getAllByRole('button', { pressed: true }).map((button) => button.textContent);

  it('offers inheriting and sending none apart, and keeps the typed credentials', () => {
    const onChange = vi.fn();
    const auth = { type: 'none' as const, bearer: { token: 'kept' } };
    const props = { request: { id: 'g', auth }, groups, onChange, ariaLabel: 'Auth type' };
    const { rerender } = render(
      <AuthTypePicker
        {...props}
        unset={{ selected: 'inherit', inheritLabel: 'Inherit (Basic)', pinInherit: false }}
      />
    );
    expect(names()).toEqual(['Inherit (Basic)', 'No Auth', 'Bearer']);
    expect(pressed()).toEqual(['Inherit (Basic)']);
    fireEvent.click(screen.getByRole('button', { name: 'No Auth' }));
    expect(onChange).toHaveBeenLastCalledWith({ ...auth, inherit: false });

    const noAuth = { ...auth, inherit: false };
    rerender(
      <AuthTypePicker
        {...props}
        request={{ id: 'g', auth: noAuth }}
        unset={{ selected: 'no-auth', inheritLabel: 'Inherit (Basic)', pinInherit: true }}
      />
    );
    expect(pressed()).toEqual(['No Auth']);
    fireEvent.click(screen.getByRole('button', { name: 'Inherit (Basic)' }));
    expect(onChange).toHaveBeenLastCalledWith({ ...auth, inherit: true });
    fireEvent.click(screen.getByRole('button', { name: 'Bearer' }));
    expect(onChange).toHaveBeenLastCalledWith({ type: 'bearer', bearer: { token: 'kept' } });
  });
});
