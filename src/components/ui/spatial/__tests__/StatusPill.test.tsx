import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StatusPill } from '../StatusPill';

describe('StatusPill', () => {
  it('shows the status code and tone for a real response', () => {
    render(<StatusPill status={404} text="Not Found" data-testid="pill" />);
    const pill = screen.getByTestId('pill');
    expect(pill).toHaveTextContent('404');
    expect(pill).toHaveAttribute('data-tone', 'danger');
  });

  it.each(['', '<none>'])('shows only the code when the reason is %j', (text) => {
    render(<StatusPill status={530} text={text} data-testid="pill" />);
    expect(screen.getByTestId('pill').textContent).toBe('530');
  });

  it('labels a failed request (status 0) with the failure title in the danger tone', () => {
    render(
      <StatusPill status={0} text="Error" failureLabel="Connection refused" data-testid="pill" />
    );
    const pill = screen.getByTestId('pill');
    expect(pill.textContent).toMatchInlineSnapshot(`"Connection refused"`);
    expect(pill).toHaveAttribute('data-tone', 'danger');
  });

  it('keeps the neutral 0 when no failure label is given', () => {
    render(<StatusPill status={0} data-testid="pill" />);
    expect(screen.getByTestId('pill')).toHaveAttribute('data-tone', 'neutral');
  });
});
