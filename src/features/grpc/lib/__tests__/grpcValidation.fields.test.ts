import { describe, expect, it } from 'vitest';
import {
  calculateJsonDepth,
  currentValidation,
  INITIAL_VALIDATION_STATE,
  validateMethodName,
  validateServiceName,
} from '../grpcValidation';

describe('validateMethodName', () => {
  it('requires a method name', () => {
    expect(validateMethodName('')).toEqual({ valid: false, error: 'Method name is required' });
  });

  it('accepts a template at builder time but refuses it when send paths disable templates', () => {
    expect(validateMethodName('{{m}}')).toEqual({ valid: true });
    expect(validateMethodName('{{m}}', { allowTemplates: false }).error).toBe(
      'The method name holds an unresolved {{variable}}: {{m}}'
    );
  });

  it('rejects names that are not protobuf identifiers', () => {
    expect(validateMethodName('say-hello').valid).toBe(false);
    expect(validateMethodName('Say_Hello1')).toEqual({ valid: true });
  });
});

describe('validateServiceName', () => {
  it('requires a service name and flags unresolved templates on send paths', () => {
    expect(validateServiceName('').error).toBe('Service name is required');
    expect(validateServiceName('{{svc}}', { allowTemplates: false }).valid).toBe(false);
  });
});

describe('calculateJsonDepth ordering', () => {
  it('keeps the deepest depth when a shallow primitive is visited after a deep branch', () => {
    expect(calculateJsonDepth({ shallow: 1, deep: { a: { b: 1 } } })).toBe(3);
  });
});

describe('currentValidation', () => {
  it('keeps an error only while the field still holds a wrong value', () => {
    const wrong = { valid: false, error: 'old' };
    const all = { url: wrong, service: wrong, method: wrong, message: wrong };
    const fixed = { url: 'http://a:1', service: 'p.S', method: 'M', message: '{}' };
    expect(currentValidation(all, fixed)).toEqual(INITIAL_VALIDATION_STATE);
    expect(currentValidation(all, { ...fixed, url: 'ftp://a' }).url.valid).toBe(false);
    // A field nobody has checked yet is not reported before its time.
    expect(currentValidation(INITIAL_VALIDATION_STATE, { ...fixed, url: 'ftp://a' }).url).toEqual({
      valid: true,
    });
  });
});
