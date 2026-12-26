import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

vi.mock('@/components/shared/CodeEditor', () => ({ default: () => null }));

import ScriptsEditor from '../ScriptsEditor';

it('offers to clear only the script that has text', () => {
  const onTest = vi.fn();
  render(
    <ScriptsEditor
      preRequestScript=""
      testScript="rs.test('x', () => {})"
      onPreRequestScriptChange={vi.fn()}
      onTestScriptChange={onTest}
    />
  );
  expect(screen.queryByRole('button', { name: 'Clear script' })).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: /^Test/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Clear script' }));
  expect(onTest).toHaveBeenCalledWith('');
});
