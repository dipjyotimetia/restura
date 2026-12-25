/** Branch names Git allows (`git check-ref-format`), so every branch it lists can be used. */

const MAX_REF_NAME = 255;

const FORBIDDEN = /[\x00-\x20\x7f~^:?*[\\]/;

/** Why Git would refuse this branch name, in words for the user, or null when it is fine. */
export function gitRefNameProblem(name: string): string | null {
  if (!name) return 'Enter a branch name.';
  if (name.length > MAX_REF_NAME)
    return `A branch name can have at most ${MAX_REF_NAME} characters.`;
  const quoted = JSON.stringify(name);
  if (FORBIDDEN.test(name)) {
    return `${quoted} is not a valid branch name: Git does not allow spaces or any of ~ ^ : ? * [ \\ in it.`;
  }
  // Git itself refuses a leading "-", which would also read as an option.
  if (name.startsWith('-'))
    return `${quoted} is not a valid branch name: it cannot start with "-".`;
  if (name === '@' || name.includes('@{') || name.includes('..')) {
    return `${quoted} is not a valid branch name: it cannot be "@" or contain ".." or "@{".`;
  }
  const badPart = name
    .split('/')
    .some((part) => part === '' || part.startsWith('.') || part.endsWith('.lock'));
  if (badPart || name.endsWith('.')) {
    return `${quoted} is not a valid branch name: no part of it can be empty, start with "." or end with ".lock", and it cannot end with ".".`;
  }
  return null;
}
