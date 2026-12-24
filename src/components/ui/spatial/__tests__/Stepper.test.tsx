import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { Stepper } from '../Stepper';

let latest = 0;
function Harness({
  initial,
  min = 100,
  max = 600,
}: {
  initial: number;
  min?: number;
  max?: number;
}) {
  const [value, setValue] = useState(initial);
  latest = value;
  return <Stepper ariaLabel="Timeout" value={value} onChange={setValue} min={min} max={max} />;
}
const field = () => screen.getByRole('spinbutton', { name: 'Timeout' });

describe('Stepper', () => {
  it('leaves a number alone while it is typed, whatever its first digits are', async () => {
    render(<Harness initial={300} />);
    await userEvent.clear(field());
    await userEvent.type(field(), '250');
    expect(field()).toHaveValue(250);
    expect(latest).toBe(250);
  });

  it('brings a number outside the range into it on blur and on Enter', async () => {
    render(<Harness initial={300} />);
    await userEvent.clear(field());
    await userEvent.type(field(), '50');
    expect(field()).toHaveValue(50);
    expect(latest).toBe(300);
    await userEvent.tab();
    expect(field()).toHaveValue(100);
    await userEvent.clear(field());
    await userEvent.type(field(), '9000{Enter}');
    expect(field()).toHaveValue(600);
    expect(latest).toBe(600);
  });

  it('goes back to the saved number when left empty', async () => {
    render(<Harness initial={300} />);
    await userEvent.clear(field());
    await userEvent.tab();
    expect(field()).toHaveValue(300);
  });

  it('steps from the committed number and stays in range', async () => {
    render(<Harness initial={599} />);
    await userEvent.click(screen.getByRole('button', { name: 'Increase Timeout' }));
    await userEvent.click(screen.getByRole('button', { name: 'Increase Timeout' }));
    expect(latest).toBe(600);
  });
});

describe('Stepper buttons', () => {
  it('say which field they change', () => {
    render(<Stepper value={1} onChange={() => undefined} ariaLabel="Max redirects" />);
    expect(screen.getByRole('button', { name: 'Increase Max redirects' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Decrease Max redirects' })).toBeInTheDocument();
  });
});
