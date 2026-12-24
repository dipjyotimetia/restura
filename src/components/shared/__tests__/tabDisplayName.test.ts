import { describe, expect, it } from 'vitest';
import { defaultRequestForType } from '@/store/useRequestStore';
import { tabDisplayName } from '../lib/tabStrip';

const nameFor = (url: string) =>
  tabDisplayName({ request: { ...defaultRequestForType('http'), url } });

describe('tabDisplayName of an unnamed request', () => {
  it.each([
    ['https://api.test/users?x=1', 'api.test/users'],
    ['localhost:9911/echo', 'localhost:9911/echo'],
    ['api.test:8080/a', 'api.test:8080/a'],
    ['{{base}}/users', '{{base}}/users'],
  ])('shows %s as %s', (url, name) => expect(nameFor(url)).toBe(name));
});
