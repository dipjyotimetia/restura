/**
 * Client-side MQTT topic validation (MQTT 3.1.1 / MQTT 5 section 4.7), so a bad
 * topic is refused with a clear message instead of a broker disconnect.
 */

/** A publish topic names one topic: no wildcards, not empty, no NUL. */
export function validatePublishTopic(topic: string): string | null {
  if (topic.length === 0) return 'Topic must not be empty.';
  if (topic.includes('\u0000')) return 'Topic must not contain a NUL character.';
  if (topic.includes('+') || topic.includes('#')) {
    return 'Publish topics must not contain wildcards (+ or #).';
  }
  return null;
}

/** A topic filter: '+' fills a whole level, '#' is the whole last level. */
export function validateTopicFilter(filter: string): string | null {
  if (filter.length === 0) return 'Topic filter must not be empty.';
  if (filter.includes('\u0000')) return 'Topic filter must not contain a NUL character.';
  const levels = filter.split('/');
  for (let i = 0; i < levels.length; i++) {
    const level = levels[i] ?? '';
    if (level.includes('#')) {
      if (level !== '#') return "'#' must occupy a whole topic level.";
      if (i !== levels.length - 1) return "'#' is only allowed as the last topic level.";
    }
    if (level.includes('+') && level !== '+') return "'+' must occupy a whole topic level.";
  }
  return null;
}
