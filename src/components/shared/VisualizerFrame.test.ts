import { describe, expect, it } from 'vitest';
import { composeVisualizerHtml } from './VisualizerFrame';

describe('composeVisualizerHtml data embedding', () => {
  it('cannot be broken out of by </script> or <!-- in the data, and round-trips', () => {
    const payload = {
      a: '</script><script>alert(1)</script>',
      b: '<!-- x -->',
      c: 'amp &     end',
    };
    const doc = composeVisualizerHtml('<p>t</p>', payload);
    const head = doc.slice(0, doc.indexOf('</head>'));
    expect(head.match(/<\/script>/g)).toHaveLength(1);
    expect(head).not.toContain('alert(1)</script>');
    expect(head).not.toContain('<!--');
    const m = /var __raw = (.*);\n/.exec(head);
    expect(m).not.toBeNull();
    expect(JSON.parse(m![1]!)).toEqual(payload);
    expect(new Function(`return ${m![1]}`)()).toEqual(payload);
  });
});
