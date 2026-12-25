import { describe, expect, it } from 'vitest';
import { suggestedFileName } from './download-name';

const name = (url: string, contentType?: string, disposition?: string) =>
  suggestedFileName(url, { contentType, disposition });

describe('suggestedFileName', () => {
  it('prefers the name the server gives, without its folders', () => {
    expect(name('https://a.dev/x', 'text/csv', 'attachment; filename="../../q3 report.csv"')).toBe(
      'q3 report.csv'
    );
  });

  it.each([
    ['https://a.dev/files/report.pdf', 'application/pdf', 'report.pdf'],
    ['https://a.dev/files/na%C3%AFve%20plan.txt?token=secret', 'text/plain', 'naïve plan.txt'],
    ['https://a.dev/users', 'application/json; charset=utf-8', 'users.json'],
    ['https://a.dev/api/v1.2', 'application/json', 'v1.2.json'],
    ['https://a.dev/', 'text/html', 'response.html'],
    ['https://a.dev/export/', 'application/octet-stream', 'export.bin'],
    ['https://a.dev/data', undefined, 'data.bin'],
    ['https://a.dev/100%', 'text/plain', '100%.txt'],
    ['https://a.dev/.bashrc', 'text/plain', 'bashrc.txt'],
    ['https://a.dev/a%2F..%2Fpasswd.txt', 'text/plain', 'a passwd.txt'],
  ])('%s (%s) → %s', (url, contentType, expected) => {
    expect(name(url, contentType)).toBe(expected);
  });
});

describe('names longer than a file system takes', () => {
  const bytes = (text: string) => new TextEncoder().encode(text).length;

  it('are cut by bytes, at whole characters, keeping the extension', () => {
    const long = '報告書😀'.repeat(60);
    const disposition = `attachment; filename*=UTF-8''${encodeURIComponent(long)}.xlsx`;
    const fromHeader = name('https://a.dev/x', undefined, disposition);
    const fromUrl = name(`https://a.dev/${encodeURIComponent(long)}.xlsx`);
    for (const cut of [fromHeader, fromUrl]) {
      expect(bytes(cut)).toBeLessThanOrEqual(200);
      expect(bytes(cut)).toBeGreaterThan(190);
      expect(cut.endsWith('.xlsx')).toBe(true);
      expect(cut).not.toMatch(/\p{Cs}/u);
    }
  });
});
