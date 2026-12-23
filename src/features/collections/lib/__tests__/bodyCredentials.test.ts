import { describe, expect, it } from 'vitest';
import { namesCredentialValue } from '../bodyCredentials';

describe('namesCredentialValue', () => {
  it.each([
    '{"id":{{id}},"password":"hunter2"}',
    '{"id":{{id}},"password":["hunter2"]}',
    '{"id":{{id}},"apiKey":12345}',
    "{'id':{{id}},'password':'hunter2'}",
    '{"variables":"{\\"password\\":\\"hunter2\\"}"}',
    '{"id":{{id}},"password":"{{prefix}}hunter2"}',
    'mutation { login(password: "hunter2") { id } }',
    '<login><password>hunter2</password></login>',
    '<login password="hunter2"/>',
    'password=hunter2',
  ])('finds the credential in %s', (text) => {
    expect(namesCredentialValue(text)).toBe(true);
  });

  it.each([
    '{"id":{{id}},"user":"ann"}',
    '{"id":{{id}},"password":"{{pw}}","token":{{t}},"apiKey":""}',
    'mutation Login($password: String!) { login(password: $password) { token } }',
    '<login><password>{{pw}}</password><token></token></login>',
    'hello',
  ])('finds none in %s', (text) => {
    expect(namesCredentialValue(text)).toBe(false);
  });
});
