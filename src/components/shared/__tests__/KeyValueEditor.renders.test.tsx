import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const describeCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock('@/lib/shared/variableScopes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/shared/variableScopes')>();
  return {
    ...actual,
    describeVariables: (inputs: Parameters<typeof actual.describeVariables>[0]) => {
      if ((inputs.baseEnvironment?.length ?? 0) > 0) describeCalls.count++;
      return actual.describeVariables(inputs);
    },
  };
});
const switchRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock('@/components/ui/switch', () => ({
  Switch: () => {
    switchRenders.count++;
    return null;
  },
}));

import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import KeyValueEditor from '../KeyValueEditor';

const ROWS = 40;

function Editor() {
  const items = useEnvironmentStore((s) => s.environments[0]?.variables ?? []);
  const update = useEnvironmentStore((s) => s.updateVariable);
  return (
    <KeyValueEditor
      items={items}
      onAdd={() => {}}
      onDelete={() => {}}
      onUpdate={(id, updates) => update('e', id, updates)}
      itemType="variable"
      enableSecrets
    />
  );
}

beforeEach(() => {
  Element.prototype.scrollIntoView ??= () => {};
  useEnvironmentStore.setState({
    activeEnvironmentId: 'e',
    environments: [
      {
        id: 'e',
        name: 'Big',
        variables: Array.from({ length: ROWS }, (_, i) => ({
          id: `v${i}`,
          key: `name_${i}`,
          value: `value ${i}`,
          enabled: true,
        })),
      },
    ],
  });
});

describe('KeyValueEditor with a large active environment', () => {
  it('a letter redraws the edited row only and builds no variable list', () => {
    render(<Editor />);
    describeCalls.count = 0;
    switchRenders.count = 0;
    const field = screen.getAllByLabelText('variable value')[3] as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'value 3x' } });
    expect(field).toHaveValue('value 3x');
    expect(switchRenders.count).toBe(1);
    expect(describeCalls.count).toBe(0);
  });

  it('still suggests variables once `{{` is typed, for that field alone', async () => {
    render(<Editor />);
    describeCalls.count = 0;
    const field = screen.getAllByLabelText('variable value')[3] as HTMLInputElement;
    await act(async () => {
      fireEvent.change(field, { target: { value: '{{name_1' } });
    });
    expect(screen.getByRole('option', { name: /^name_17/ })).toBeInTheDocument();
    expect(describeCalls.count).toBeLessThanOrEqual(3);
  });
});
