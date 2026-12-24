import { describe, expect, it } from 'vitest';
import { areVariablesEdited, markVariablesEdited, nextAutoVariables } from '../variablesEdited';

describe('variablesEdited', () => {
  it('remembers tabs whose variables were hand-edited', () => {
    expect(areVariablesEdited('tab-a')).toBe(false);
    markVariablesEdited('tab-a');
    expect(areVariablesEdited('tab-a')).toBe(true);
    expect(areVariablesEdited('tab-b')).toBe(false);
  });

  it('ignores a missing tab id', () => {
    markVariablesEdited(undefined);
    expect(areVariablesEdited(undefined)).toBe(false);
  });
});

describe('nextAutoVariables', () => {
  it('replaces its own earlier template, but not text it did not write', () => {
    expect(nextAutoVariables('auto-1', '{}', 'T1')).toBe('T1');
    expect(nextAutoVariables('auto-1', 'T1', 'T1')).toBeNull();
    expect(nextAutoVariables('auto-1', 'T1', 'T2')).toBe('T2');
    expect(nextAutoVariables('auto-1', 'saved by the user', 'T3')).toBeNull();
  });

  it('goes back to {} when the query drops its variables', () => {
    nextAutoVariables('auto-2', '', 'T1');
    expect(nextAutoVariables('auto-2', 'T1', '{}')).toBe('{}');
  });

  it('stops once the user has edited the variables', () => {
    nextAutoVariables('auto-3', '{}', 'T1');
    markVariablesEdited('auto-3');
    expect(nextAutoVariables('auto-3', 'T1', 'T2')).toBeNull();
    expect(nextAutoVariables('auto-3', '', 'T2')).toBeNull();
  });

  it('fills in a template without a tab, but cannot call it its own afterwards', () => {
    expect(nextAutoVariables(undefined, '', 'T1')).toBe('T1');
    expect(nextAutoVariables(undefined, 'T1', 'T1')).toBeNull();
    expect(nextAutoVariables(undefined, 'T1', 'T2')).toBeNull();
  });

  it('takes over text that already reads like the template', () => {
    expect(nextAutoVariables('auto-5', 'T1', 'T1')).toBeNull();
    expect(nextAutoVariables('auto-5', 'T1', 'T2')).toBe('T2');
  });

  it('writes nothing for a query without variables', () => {
    expect(nextAutoVariables('auto-4', '', '{}')).toBeNull();
    expect(nextAutoVariables('auto-4', '{}', '{}')).toBeNull();
  });
});
