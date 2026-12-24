import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { areVariablesEdited } from '../../lib/variablesEdited';
import { GraphQLVariablesTab } from '../GraphQLVariablesTab';

vi.mock('@/components/shared/CodeEditor', () => ({
  default: (props: Record<string, never> & { onChange: (value: string) => void }) => (
    <textarea
      aria-label={props.ariaLabel}
      data-path={props.path}
      value={props.value}
      onChange={(event) => props.onChange(event.target.value)}
    />
  ),
}));

it.each([
  ['tab-1', 'tab-tab-1-graphql-variables'],
  [undefined, null],
])('marks the variables of %s as edited and shares its model', async (tabId, path) => {
  const onChange = vi.fn();
  render(<GraphQLVariablesTab tabId={tabId} value="{}" onChange={onChange} />);
  const editor = await screen.findByLabelText('GraphQL variables');
  expect(editor.getAttribute('data-path')).toBe(path);
  expect(areVariablesEdited(tabId)).toBe(false);
  fireEvent.change(editor, { target: { value: '{"id":1}' } });
  expect(onChange).toHaveBeenCalledWith('{"id":1}');
  expect(areVariablesEdited(tabId)).toBe(tabId !== undefined);
});
