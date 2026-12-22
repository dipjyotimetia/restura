import { expect, it } from 'vitest';
import { ipcErrorMessage } from '../ipcErrorMessage';

it.each([
  [
    "Error invoking remote method 'kafka:produce': IpcValidationError: Invalid IPC payload for kafka:produce: record.topic: Bad topic",
    'record.topic: Bad topic',
  ],
  [
    "Error invoking remote method 'mqtt:publish': Error: Rate limit exceeded",
    'Rate limit exceeded',
  ],
  ['Broker said no: Error: x', 'Broker said no: Error: x'],
  ['', 'Failed'],
])('%s', (message, expected) => {
  expect(ipcErrorMessage(new Error(message), 'Failed')).toBe(expected);
});

it('falls back for a value that is not an Error', () => {
  expect(ipcErrorMessage('x', 'Failed')).toBe('Failed');
});
