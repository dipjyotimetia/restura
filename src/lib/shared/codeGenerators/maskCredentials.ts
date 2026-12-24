import { bodyTokenPatterns } from '@shared/protocol/secret-patterns';
import {
  CONSOLE_REDACTED,
  isConsoleCredentialHeader,
  isCredentialQueryParam,
  redactJsonLikeFields,
  sanitizeConsoleUrl,
} from '../console-sanitization';

/**
 * Credentials typed straight into a request, masked for a code snippet by the
 * console's rules. A value that still holds a `{{variable}}` stays: the
 * variable's name tells the reader what to fill in, and gives nothing away.
 * Unlike the console, text is never re-serialised, so numbers stay as written.
 */
const hasReference = (value: string): boolean => value.includes('{{');

export function maskText(text: string): string {
  const masked = redactJsonLikeFields(text, hasReference);
  return bodyTokenPatterns().reduce((out, re) => out.replace(re, CONSOLE_REDACTED), masked);
}

export function maskHeader(name: string, value: string): string {
  if (!isConsoleCredentialHeader(name)) return maskText(value);
  if (!value || hasReference(value)) return value;
  // `Authorization: Bearer …`: the scheme is no secret, and the reader needs it.
  const scheme = /authorization$/i.test(name) ? /^[\w-]+\s+(?=\S)/.exec(value)?.[0] : undefined;
  return `${scheme ?? ''}${CONSOLE_REDACTED}`;
}

/** A query parameter or form field. */
export function maskField(name: string, value: string): string {
  if (!isCredentialQueryParam(name)) return maskText(value);
  return maskValue(value);
}

/** A URL-encoded body: masked fields only, every other byte as typed. */
export function maskFormText(text: string): string {
  return text
    .split('&')
    .map((pair) => {
      const eq = pair.indexOf('=');
      if (eq < 0) return pair;
      const [name = ''] = new URLSearchParams(pair).keys();
      const value = pair.slice(eq + 1);
      const masked = maskField(name, value);
      return masked === value ? pair : `${pair.slice(0, eq)}=${encodeURIComponent(masked)}`;
    })
    .join('&');
}

const maskValue = (value: string): string =>
  !value || hasReference(value) ? value : CONSOLE_REDACTED;

export function maskUrl(url: string): string {
  if (!hasReference(url)) return sanitizeConsoleUrl(url);
  const [, start = '', query = '', hash = ''] = /^([^?#]*)(\?[^#]*)?([\s\S]*)$/.exec(url) ?? [];
  const base = start.replace(
    /^((?:[\w+.-]+|\{\{[^{}]*\}\}):\/\/)([^/@]*)@/,
    (_all, scheme: string, userinfo: string) =>
      `${scheme}${userinfo.split(':').map(maskValue).join(':')}@`
  );
  const fields = (part: string) => part && `${part[0]}${maskFormText(part.slice(1))}`;
  return `${base}${fields(query)}${fields(hash)}`;
}
