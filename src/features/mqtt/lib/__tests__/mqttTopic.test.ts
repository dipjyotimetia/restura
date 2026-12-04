import { describe, expect, it } from 'vitest';
import { validatePublishTopic, validateTopicFilter } from '@/features/mqtt/lib/mqttTopic';

describe('validatePublishTopic', () => {
  it('accepts plain topics', () => {
    expect(validatePublishTopic('sensors/temp/1')).toBeNull();
    expect(validatePublishTopic('$SYS/broker/uptime')).toBeNull();
  });

  it('rejects wildcards and empty topics', () => {
    expect(validatePublishTopic('sensors/+/temp')).toMatch(/wildcard/i);
    expect(validatePublishTopic('sensors/#')).toMatch(/wildcard/i);
    expect(validatePublishTopic('')).toMatch(/empty/i);
  });
});

describe('validateTopicFilter', () => {
  it('accepts valid filters', () => {
    for (const f of ['#', '+', 'a/+/b', 'a/#', 'a/+/#', '+/+', '/', 'a//b']) {
      expect(validateTopicFilter(f), f).toBeNull();
    }
  });

  it("rejects '#' that is not last or not a whole level", () => {
    expect(validateTopicFilter('a/#/b')).toMatch(/last/);
    expect(validateTopicFilter('a#')).toMatch(/whole/);
    expect(validateTopicFilter('a/b#')).toMatch(/whole/);
  });

  it("rejects '+' that is not a whole level, and empty filters", () => {
    expect(validateTopicFilter('a+/b')).toMatch(/whole/);
    expect(validateTopicFilter('a/+b')).toMatch(/whole/);
    expect(validateTopicFilter('')).toMatch(/empty/i);
  });
});

describe('NUL handling and wildcard placement', () => {
  it('rejects a NUL character in publish topics and filters', () => {
    expect(validatePublishTopic('a\u0000b')).toMatch(/NUL/);
    expect(validateTopicFilter('a/\u0000')).toMatch(/NUL/);
  });

  it('accepts a leading + level with a trailing # and rejects a trailing mixed + level', () => {
    expect(validateTopicFilter('+/a/#')).toBeNull();
    expect(validateTopicFilter('a/b+')).toMatch(/whole/);
  });

  it('rejects wildcards in publish topics even inside a level', () => {
    expect(validatePublishTopic('a+b')).toMatch(/wildcard/i);
    expect(validatePublishTopic('a#')).toMatch(/wildcard/i);
  });
});
