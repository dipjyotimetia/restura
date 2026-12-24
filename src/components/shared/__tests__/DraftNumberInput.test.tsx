import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { wholeNumber } from '@/hooks/useNumberDraft';
import { DraftNumberInput } from '../DraftNumberInput';

function setup(initial: number, toSaved: (typed: number) => number | undefined) {
  const saved = vi.fn();
  function Field() {
    const [value, setValue] = useState(initial);
    return (
      <DraftNumberInput
        aria-label="Amount"
        value={value}
        toSaved={toSaved}
        onValueChange={(next) => {
          saved(next);
          setValue(next);
        }}
      />
    );
  }
  render(<Field />);
  return { saved, field: screen.getByRole('spinbutton', { name: 'Amount' }) };
}

describe('DraftNumberInput', () => {
  it('can be cleared and retyped', async () => {
    const user = userEvent.setup();
    const { saved, field } = setup(30000, wholeNumber(0, 600_000));
    await user.clear(field);
    expect(field).toHaveValue(null);
    expect(saved).not.toHaveBeenCalled();
    await user.type(field, '5000');
    expect(saved).toHaveBeenLastCalledWith(5000);
    await user.tab();
    expect(field).toHaveValue(5000);
  });

  it('shows the last good number when left empty', async () => {
    const user = userEvent.setup();
    const { field } = setup(12, wholeNumber(1));
    await user.clear(field);
    await user.tab();
    expect(field).toHaveValue(12);
  });

  it('goes back to the first value when emptied one digit at a time', async () => {
    const user = userEvent.setup();
    const { saved, field } = setup(30000, wholeNumber(0));
    await user.click(field);
    await user.keyboard('{End}{Backspace>5/}');
    expect(field).toHaveValue(null);
    expect(saved).toHaveBeenLastCalledWith(3);
    await user.tab();
    expect(saved).toHaveBeenLastCalledWith(30000);
    expect(field).toHaveValue(30000);
  });

  it('keeps a number past the limit while typing, saves the limit and shows it on blur', async () => {
    const user = userEvent.setup();
    const { saved, field } = setup(8, wholeNumber(1, 50));
    await user.clear(field);
    await user.type(field, '300');
    expect(field).toHaveValue(300);
    expect(saved).toHaveBeenLastCalledWith(50);
    await user.tab();
    expect(field).toHaveValue(50);
  });

  it('lets a fraction be typed from its zero', async () => {
    const user = userEvent.setup();
    const { saved, field } = setup(1, (typed) => (typed > 0 ? typed : undefined));
    await user.clear(field);
    await user.type(field, '0.25');
    expect(saved).toHaveBeenLastCalledWith(0.25);
  });
});
