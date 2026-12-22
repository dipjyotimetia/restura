import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GrpcMethodContext } from '../GrpcMethodContext';

describe('GrpcMethodContext', () => {
  it('says so when no method is picked instead of naming a placeholder', () => {
    const props = { methodType: 'unary', showSchema: false, onToggleSchema: vi.fn() } as const;
    const { rerender } = render(
      <GrpcMethodContext {...props} methodName="" selectedMethod={null} />
    );
    expect(screen.getByText('No method selected')).toBeInTheDocument();
    rerender(<GrpcMethodContext {...props} methodName="Get" selectedMethod={null} />);
    expect(screen.getByText('Get')).toBeInTheDocument();
    expect(screen.queryByText('No method selected')).toBeNull();
  });
});
