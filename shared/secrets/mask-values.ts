import { bytesToBase64 } from '../protocol/base64';

const REDACTED = '[redacted]';
/** Shorter values would blank out ordinary text. */
const MIN_LENGTH = 4;

/** Replaces the secrets in a text, also where they were encoded on their way out. */
export function secretMasker(secrets: Iterable<string>): (text: string) => string {
  const forms = [...secrets].filter((secret) => secret.length >= MIN_LENGTH).flatMap(formsOf);
  // The longest first: one secret can be the start of another.
  const ordered = [...new Set(forms)]
    .filter((form) => form.length >= MIN_LENGTH)
    .sort((a, b) => b.length - a.length);
  return (text) => ordered.reduce((out, form) => out.replaceAll(form, REDACTED), text);
}

export const maskText = (text: string, secrets: Iterable<string>): string =>
  secretMasker(secrets)(text);

function formsOf(secret: string): string[] {
  const forms = [
    secret,
    // A host name.
    secret.toLowerCase(),
    JSON.stringify(secret).slice(1, -1),
    new URLSearchParams([['', secret]]).toString().slice(1),
    ...urlForms(secret),
    ...base64Forms(secret),
  ];
  for (const encode of [encodeURIComponent, encodeURI]) {
    try {
      forms.push(encode(secret));
    } catch {
      // Half of a surrogate pair can't be encoded, and is then not sent that way either.
    }
  }
  return forms;
}

/** As `new URL()` writes it in a query, a path and a password. */
function urlForms(secret: string): string[] {
  const url = new URL('http://h/');
  url.search = `?${secret}`;
  url.pathname = `/${secret}`;
  url.password = secret;
  return [url.search.slice(1), url.pathname.slice(1), url.password];
}

/**
 * Its part of any base64 text around it, such as `Basic …`. That depends on where the
 * secret starts in a group of three bytes. Characters it shares with its neighbours stay.
 */
function base64Forms(secret: string): string[] {
  const bytes = new TextEncoder().encode(secret);
  return [0, 1, 2].flatMap((offset) => {
    const padded = new Uint8Array(offset + bytes.length);
    padded.set(bytes, offset);
    const own = bytesToBase64(padded).slice(
      Math.ceil((offset * 8) / 6),
      Math.floor((padded.length * 8) / 6)
    );
    return [own, own.replaceAll('+', '-').replaceAll('/', '_')];
  });
}
