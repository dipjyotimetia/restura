import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ResponseStats } from '../ResponseStats';

describe('ResponseStats', () => {
  it('shows time and size, and no HTTP version when none was negotiated', () => {
    render(<ResponseStats response={{ time: 251, size: 378 }} />);
    expect(screen.getByText('251ms')).toBeInTheDocument();
    expect(screen.getByText('378 Bytes')).toBeInTheDocument();
    expect(screen.queryByText('HTTP')).toBeNull();
  });

  it.each([
    ['h1.1', 'HTTP/1.1'],
    ['h2', 'HTTP/2'],
    ['h3', 'HTTP/3'],
  ] as const)('names %s as %s', (negotiatedAlpn, label) => {
    render(<ResponseStats response={{ time: 1, size: 1, negotiatedAlpn }} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });
});
