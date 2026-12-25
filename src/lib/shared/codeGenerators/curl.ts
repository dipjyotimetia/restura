import {
  escapeShell,
  type GenerateOptions,
  proxyUrlOf,
  shellMethodWord,
  snippetProxy,
  urlWithParams,
} from './types';

/** curl reads `;` and `,` in a `-F` file name as separators unless the name is quoted. */
const filePath = (name: string): string =>
  /[;,"\\]/.test(name) ? `"${name.replace(/[\\"]/g, '\\$&')}"` : name;

export const generateCurl = (options: GenerateOptions): string => {
  const { request, resolvedUrl, resolvedHeaders, resolvedParams, settings, formData } = options;

  const hasBody = Boolean(formData?.length || (request.body.type !== 'none' && request.body.raw));
  // `-X HEAD` waits for a body that never comes. curl refuses `--head` next to a body.
  const head = request.method.toUpperCase() === 'HEAD' && !hasBody;
  let curl = head ? 'curl --head' : `curl -X ${shellMethodWord(request.method)}`;

  const urlStr = resolvedUrl || 'https://api.example.com';
  let target = urlStr;
  try {
    target = urlWithParams(new URL(urlStr), resolvedParams);
  } catch {
    // Not a full URL yet: shown as typed.
  }
  // curl expands `[1-3]` and `{a,b}` in a URL, so `?filter[name]=x` is an error.
  if (/[[\]{}]/.test(target.replace(/^\w+:\/\/\[[^\]]*\]/, ''))) curl += ' --globoff';
  curl += ` ${escapeShell(target)}`;

  Object.entries(resolvedHeaders).forEach(([key, value]) => {
    // `-H 'Key:'` tells curl to REMOVE the header; `Key;` sends it empty.
    curl += ` \\\n  -H ${escapeShell(value === '' ? `${key};` : `${key}: ${value}`)}`;
  });

  if (formData) {
    for (const field of formData) {
      // `-F` treats a leading `@`/`<` and `;type=` as directives; only files
      // want that. Text fields go through `--form-string`, which is literal.
      curl +=
        field.type === 'file'
          ? ` \\\n  -F ${escapeShell(`${field.key}=@${filePath(field.value)}${field.contentType ? `;type=${field.contentType}` : ''}`)}`
          : ` \\\n  --form-string ${escapeShell(`${field.key}=${field.value}`)}`;
    }
  } else if (request.body.type !== 'none' && request.body.raw) {
    // `-d @file` reads a file; `--data-raw` sends the body verbatim.
    curl += ` \\\n  --data-raw ${escapeShell(request.body.raw)}`;
  }

  const proxyConfig = snippetProxy(settings?.proxy);
  if (proxyConfig) {
    curl += ` \\\n  --proxy ${escapeShell(proxyUrlOf(proxyConfig))}`;
    if (proxyConfig.auth?.scheme === 'ntlm') curl += ` \\\n  --proxy-ntlm`;
    // curl takes the ticket only when a user name is given, even an empty one.
    if (proxyConfig.auth?.scheme === 'negotiate') {
      curl += ` \\\n  --proxy-negotiate --proxy-user ':'`;
    }
  }

  if (settings?.timeout) {
    curl += ` \\\n  --max-time ${Math.ceil(settings.timeout / 1000)}`;
  }

  if (settings?.verifySsl === false) {
    curl += ` \\\n  --insecure`;
  }

  // The app follows redirects unless told not to; curl does not by default,
  // and `--max-redirs` is inert without `-L`.
  if (settings?.followRedirects === false) {
    curl += ` \\\n  --no-location`;
  } else {
    curl += ` \\\n  -L`;
    if (settings?.maxRedirects) curl += ` \\\n  --max-redirs ${settings.maxRedirects}`;
  }

  return curl;
};
