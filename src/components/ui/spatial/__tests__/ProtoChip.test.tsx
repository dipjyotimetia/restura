import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ProtoChip } from '../ProtoChip';

describe('ProtoChip', () => {
  it('is plain coloured text in lists and a chip with a glyph elsewhere', () => {
    const { container, rerender } = render(<ProtoChip protocol="grpc" size="sm" />);
    expect(screen.getByText('gRPC')).toHaveClass('min-w-9');
    expect(container.querySelector('svg')).toBeNull();
    rerender(<ProtoChip protocol="grpc" />);
    expect(container.querySelector('svg')).not.toBeNull();
  });
});
