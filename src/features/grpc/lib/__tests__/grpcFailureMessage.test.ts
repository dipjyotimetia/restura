import { expect, it } from 'vitest';
import { grpcFailureMessage } from '../grpcFailureMessage';

it.each([
  ['{"error":"order not found"}', 'NOT_FOUND', 'order not found'],
  ['{"error":""}', 'NOT_FOUND', 'NOT_FOUND'],
  ['{"error":{"code":5}}', 'NOT_FOUND', 'NOT_FOUND'],
  ['null', 'NOT_FOUND', 'NOT_FOUND'],
  ['<html>', 'UNAVAILABLE', 'UNAVAILABLE'],
  ['', '', 'Unknown error'],
])('body %j with status text %j reads %j', (body, grpcStatusText, expected) => {
  expect(grpcFailureMessage({ body, grpcStatusText })).toBe(expected);
});
