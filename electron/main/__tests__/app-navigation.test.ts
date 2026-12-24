// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isSameDocumentReload } from '../security/app-navigation';

const APP = 'file:///opt/Restura/resources/app.asar/dist/web/index.html';

describe('isSameDocumentReload', () => {
  it('lets the app page reload itself, whatever the hash route', () => {
    expect(isSameDocumentReload(APP, APP)).toBe(true);
    expect(isSameDocumentReload(`${APP}#/`, `${APP}#/ai-lab`)).toBe(true);
  });

  it.each([
    'https://evil.example/',
    'file:///etc/passwd',
    'file:///opt/Restura/resources/app.asar/dist/web/other.html',
    `${APP}?x=1`,
    'data:text/html,hi',
    '',
  ])('blocks %j', (target) => {
    expect(isSameDocumentReload(`${APP}#/`, target)).toBe(false);
  });

  it('never allows a remote page to count as the app', () => {
    expect(isSameDocumentReload('https://evil.example/', 'https://evil.example/')).toBe(false);
    expect(isSameDocumentReload('', '')).toBe(false);
  });
});
