import { describe, expect, it } from 'vitest';
import { decodeText, isBinaryContentType } from './binary';

describe('isBinaryContentType', () => {
  it('treats AWS JSON protocol content types as text', () => {
    expect(isBinaryContentType('application/x-amz-json-1.0')).toBe(false);
    expect(isBinaryContentType('application/x-amz-json-1.1; charset=utf-8')).toBe(false);
  });

  it('still treats real binary types as binary', () => {
    expect(isBinaryContentType('application/octet-stream')).toBe(true);
    expect(isBinaryContentType('image/png')).toBe(true);
    expect(isBinaryContentType('application/x-amz-cbor-1.1')).toBe(true);
  });
});

describe('decodeText', () => {
  const latin1 = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
  const utf16 = (text: string, bigEndian: boolean) => {
    const bytes = new DataView(new ArrayBuffer(text.length * 2 + 2));
    [0xfeff, ...[...text].map((char) => char.charCodeAt(0))].forEach((unit, i) => {
      bytes.setUint16(i * 2, unit, !bigEndian);
    });
    return new Uint8Array(bytes.buffer);
  };
  const xml = '<?xml version="1.0" encoding="ISO-8859-1"?><a>café</a>';

  it('uses the encoding that XML and HTML name themselves', () => {
    expect(decodeText(latin1(xml), 'application/soap+xml')).toBe(xml);
    const html = '<html><meta charset="windows-1252"><p>café';
    expect(decodeText(latin1(html), 'text/html')).toBe(html);
  });

  it('prefers the charset of the header, and a byte order mark to both', () => {
    const bytes = new TextEncoder().encode(xml);
    expect(decodeText(bytes, 'text/xml; charset=utf-8')).toBe(xml);
    expect(decodeText(utf16('<a>é</a>', false), 'text/xml')).toBe('<a>é</a>');
    expect(decodeText(utf16('<a>é</a>', true), 'text/xml; charset=utf-8')).toBe('<a>é</a>');
  });

  it('reads anything else as UTF-8', () => {
    const utf8 = (text: string) => new TextEncoder().encode(text);
    const wrong = '<?xml version="1.0" encoding="UTF-16"?><a>é</a>';
    expect(decodeText(utf8(wrong), 'text/xml')).toBe(wrong);
    const unknown = '<?xml version="1.0" encoding="x-nope"?><a>é</a>';
    expect(decodeText(utf8(unknown), 'text/xml')).toBe(unknown);
    expect(decodeText(utf8(xml), 'text/plain')).toBe(xml);
    expect(decodeText(utf8('é'), undefined)).toBe('é');
  });
});
