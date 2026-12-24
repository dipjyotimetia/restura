import { describe, expect, it } from 'vitest';
import ScriptExecutor from './script-executor';
import { SCRIPT_BODY_MAX_BYTES } from './script-executor-values';

const MB = 1024 * 1024;

async function run(script: string, body: string) {
  const result = await new ScriptExecutor({}).executeScript(script, {
    response: {
      status: 200,
      statusText: 'OK',
      headers: {},
      body,
      time: 1,
      size: body.length,
    } as never,
  });
  return { ...result, tests: result.tests ?? [] };
}

describe('scripts and a large response body', () => {
  it('reads a multi-megabyte JSON body, more than once', async () => {
    const row = '{"id":1,"name":"Ada"},';
    const body = `[${row.repeat((3 * MB) / row.length).slice(0, -1)}]`;
    const { tests, errors } = await run(
      `pm.test('json', () => pm.expect(pm.response.json()[1].name).to.equal('Ada'));
       pm.test('text', () => pm.expect(pm.response.text().length).to.equal(${body.length}));
       pm.test('same', () => pm.expect(response.body === response.body).to.equal(true));`,
      body
    );
    expect(errors).toEqual([]);
    expect(tests.map((t) => [t.name, t.passed])).toEqual([
      ['json', true],
      ['text', true],
      ['same', true],
    ]);
  });

  it('names the limit when a script reads a body that does not fit, and leaves the rest usable', async () => {
    const { tests } = await run(
      `pm.test('status', () => pm.response.to.have.status(200));
       pm.test('size', () => pm.expect(pm.response.responseSize).to.be.above(1));
       pm.test('body', () => pm.expect(pm.response.json()).to.be.ok);`,
      'x'.repeat(SCRIPT_BODY_MAX_BYTES + 1)
    );
    expect(tests.map((t) => t.passed)).toEqual([true, true, false]);
    expect(tests[2]?.error).toContain('too large for scripts: it needs 48.0 MB');
  });

  it('counts text outside Latin-1 at two bytes a character', async () => {
    const { tests } = await run(
      `pm.test('body', () => pm.expect(pm.response.text()).to.be.ok);`,
      'ж'.repeat(SCRIPT_BODY_MAX_BYTES / 2 + 1)
    );
    expect(tests[0]?.error).toContain('too large for scripts');
  });

  it('says so when a body fits but its parsed JSON does not', async () => {
    const { tests } = await run(
      `pm.test('body', () => pm.response.json());`,
      `[${'0,'.repeat(9 * MB)}0]`
    );
    expect(tests[0]).toMatchObject({
      passed: false,
      error: expect.stringContaining('too large for scripts to parse as JSON'),
    });
  });
});
