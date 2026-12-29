import { replaceVariableTokens } from '../../variables/tokens';

/**
 * Why an `Authorization` header can't be sent as text: the author's editor would have
 * encoded or signed it. `{{tokens}}` left in it count as harmless.
 */
export function authorizationProblem(header: string): string | undefined {
  const text = replaceVariableTokens(header, () => TOKEN).trim();
  const [scheme = '', first = '', ...rest] = text.split(/\s+/);
  switch (scheme.toLowerCase()) {
    case 'aws':
    case 'cognito':
      return rest.length > 0
        ? 'the Authorization header has to be signed, which is not supported'
        : undefined;
    case 'basic':
      // Encoded credentials have neither a colon nor a space.
      return rest.length > 0 || first.includes(':') ? readable('Basic') : undefined;
    case 'digest':
      // A header that is already worked out has a `response`. A token may stand for it alone
      // or after a parameter. Next to a bare word it is a name or a password.
      if (!first || /\bresponse\s*=/i.test(text)) return undefined;
      if (text.includes(TOKEN) && (rest.length === 0 || first.includes('='))) return undefined;
      return readable('Digest');
    default:
      return undefined;
  }
}

/** Stands for a `{{token}}`: one word without a colon. */
const TOKEN = '\u0000';

const readable = (scheme: string) =>
  `the Authorization header would show a name and password. Write "${scheme} {{user}} {{password}}"`;
