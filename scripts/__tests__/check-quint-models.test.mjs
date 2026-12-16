import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { MODELS, MODELS_DIR, parseTlcStats, verifyOutcome } from '../check-quint-models.mjs';

test('reads TLC state counts, with or without thousands separators', () => {
  assert.deepEqual(
    parseTlcStats('299125 states generated, 55986 distinct states found, 0 states left'),
    {
      generated: 299125,
      distinct: 55986,
    }
  );
  assert.deepEqual(parseTlcStats('2,075 states generated, 682 distinct states found'), {
    generated: 2075,
    distinct: 682,
  });
  assert.equal(parseTlcStats('error: parsing failed'), undefined);
});

test('a negative control counts only a real counterexample, not a tool error', () => {
  assert.equal(verifyOutcome(0, '[ok] No violation found (532ms).'), 'holds');
  assert.equal(
    verifyOutcome(1, '[violation] Found an issue\nerror: found a counterexample'),
    'violated'
  );
  assert.equal(verifyOutcome(1, 'error: parsing failed'), 'error');
  assert.equal(verifyOutcome(1, 'error: typechecking failed'), 'error');
  assert.equal(verifyOutcome(0, ''), 'error');
});

test('every model file exists and declares the modules and invariants the checker names', () => {
  for (const model of MODELS) {
    const path = join(MODELS_DIR, model.file);
    assert.ok(existsSync(path), `${model.file} is missing`);
    const source = readFileSync(path, 'utf8');
    const mains = [
      ...model.tests,
      ...model.safe.map((c) => c.main),
      ...model.broken.map((c) => c.main),
    ];
    for (const main of mains) assert.match(source, new RegExp(`^module ${main} \\{`, 'm'), main);
    const invariants = [
      ...model.safe.flatMap((c) => c.invariants),
      ...model.broken.flatMap((c) => [c.violates, ...c.holds]),
    ];
    for (const name of invariants)
      assert.match(source, new RegExp(`^\\s*(?:pure\\s+)?val\\s+${name}\\s*=`, 'm'), name);
  }
});
