import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { parseSetCookies, ResponseCookiesPanel } from '../ResponseCookiesPanel';
import { emptyBodyReason } from '../ResponseEmptyState';

describe('parseSetCookies', () => {
  it('splits name, value and attributes and reads the security flags', () => {
    const [c] = parseSetCookies(['sid=a=b; Path=/; Secure; HttpOnly; SameSite=Lax']);
    expect(c).toEqual({
      name: 'sid',
      value: 'a=b',
      attrs: ['Path=/', 'Secure', 'HttpOnly', 'SameSite=Lax'],
      secure: true,
      httpOnly: true,
    });
  });
});

describe('ResponseCookiesPanel', () => {
  it('renders attribute chips and flags missing Secure/HttpOnly', () => {
    render(<ResponseCookiesPanel setCookies={['theme=dark; Path=/']} />);
    expect(screen.getByText('Path=/')).toBeInTheDocument();
    expect(screen.getByText('No Secure')).toBeInTheDocument();
    expect(screen.getByText('No HttpOnly')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy cookie theme' })).toBeInTheDocument();
  });

  it('shows an empty state with no cookies', () => {
    render(<ResponseCookiesPanel setCookies={[]} />);
    expect(screen.getByText('No cookies set by this response')).toBeInTheDocument();
  });
});

describe('emptyBodyReason', () => {
  it('explains the common empty-body cases', () => {
    expect(emptyBodyReason(200, 'HEAD')).toMatch(/HEAD/);
    expect(emptyBodyReason(204)).toMatch(/204 No Content/);
    expect(emptyBodyReason(304)).toMatch(/304 Not Modified/);
    expect(emptyBodyReason(302)).toMatch(/Location/);
    expect(emptyBodyReason(200)).toMatch(/empty body/);
  });
});
