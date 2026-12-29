import { replaceVariableTokens } from '../../variables/tokens';

/**
 * Why an `Authorization` header can't be sent as text: the author's editor would have
 * encoded or signed it. `{{tokens}}` left in it count as harmless.
 */
export function authorizationProblem(header: string): string | undefined {
  const text = replaceVariableTokens(header, () => 'response=').trim();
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
      // A header that is already worked out has a `response`.
      return first && !/\bresponse\s*=/i.test(text) ? readable('Digest') : undefined;
    default:
      return undefined;
  }
}

const readable = (scheme: string) =>
  `the Authorization header would show a name and password. Write "${scheme} {{user}} {{password}}", both not empty`;
