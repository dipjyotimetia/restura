import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReflectionMethodInfo } from '@/types';

const platform = vi.hoisted(() => ({ electron: true }));
vi.mock('@/lib/shared/platform', async (orig) => ({
  ...(await orig<typeof import('@/lib/shared/platform')>()),
  isElectron: () => platform.electron,
}));

import { GrpcMethodContext } from '../GrpcMethodContext';

const watch: ReflectionMethodInfo = {
  name: 'Watch',
  fullName: 'shop.v1.Shop.Watch',
  inputType: 'shop.v1.WatchRequest',
  outputType: 'shop.v1.Item',
  clientStreaming: false,
  serverStreaming: true,
} as ReflectionMethodInfo;

function show(props: Partial<Parameters<typeof GrpcMethodContext>[0]> = {}) {
  const onMethodTypeChange = vi.fn();
  render(
    <GrpcMethodContext
      methodType="unary"
      onMethodTypeChange={onMethodTypeChange}
      selectedMethod={null}
      showSchema={false}
      onToggleSchema={vi.fn()}
      {...props}
    />
  );
  return onMethodTypeChange;
}

afterEach(() => {
  platform.electron = true;
});

describe('GrpcMethodContext', () => {
  it('lets the user choose the method type while there is no schema', () => {
    const onChange = show();
    fireEvent.click(screen.getByRole('radio', { name: 'Bidi' }));
    expect(onChange).toHaveBeenCalledWith('bidirectional-streaming');
  });

  it('states the type and messages of a method from the schema instead of asking', () => {
    show({ methodType: 'server-streaming', selectedMethod: watch });
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.getByText('Server streaming')).toBeInTheDocument();
    expect(screen.getByText('WatchRequest → Item')).toBeInTheDocument();
  });

  it('keeps the choice when the saved type contradicts the schema', () => {
    const onChange = show({ methodType: 'unary', selectedMethod: watch });
    fireEvent.click(screen.getByRole('radio', { name: 'Server' }));
    expect(onChange).toHaveBeenCalledWith('server-streaming');
  });

  it('web: does not switch to a type that needs the desktop app', () => {
    platform.electron = false;
    const onChange = show();
    fireEvent.click(screen.getByRole('radio', { name: /Client/ }));
    expect(onChange).not.toHaveBeenCalled();
  });
});
