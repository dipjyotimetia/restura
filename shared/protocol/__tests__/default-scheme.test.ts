import { describe, expect, it } from 'vitest';
import { withDefaultScheme } from '../default-scheme';

describe('withDefaultScheme', () => {
  it.each([
    ['https://a.example/x', 'https://a.example/x'],
    ['http://a.example', 'http://a.example'],
    ['ws://a.example', 'ws://a.example'],
    ['HTTP://A.example', 'HTTP://A.example'],
  ])('leaves %s unchanged', (input, expected) => {
    expect(withDefaultScheme(input)).toBe(expected);
  });

  it.each([
    ['echo.restura.dev/anything', 'https://echo.restura.dev/anything'],
    ['api.example.com:8443/x', 'https://api.example.com:8443/x'],
    ['user:pw@api.example.com', 'https://user:pw@api.example.com'],
    ['10.0.0.5/x', 'https://10.0.0.5/x'],
    ['localhost.example.com/x', 'https://localhost.example.com/x'],
  ])('defaults %s to https', (input, expected) => {
    expect(withDefaultScheme(input)).toBe(expected);
  });

  it.each([
    ['localhost', 'http://localhost'],
    ['localhost:3000/x', 'http://localhost:3000/x'],
    ['LOCALHOST:3000', 'http://LOCALHOST:3000'],
    ['127.0.0.1:8080/a?b=1', 'http://127.0.0.1:8080/a?b=1'],
    ['127.1.2.3', 'http://127.1.2.3'],
    ['[::1]:9000/x', 'http://[::1]:9000/x'],
    ['0.0.0.0:80', 'http://0.0.0.0:80'],
    ['localhost?x=1', 'http://localhost?x=1'],
  ])('defaults loopback %s to http', (input, expected) => {
    expect(withDefaultScheme(input)).toBe(expected);
  });
});
