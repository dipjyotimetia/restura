/**
 * What a `.http` / `.rest` file says, as the VS Code REST Client, JetBrains IDEs and
 * Visual Studio write it. The one rule: send what the author's editor would send, or
 * don't send and say why.
 */

/** Why something in the file is not honoured. Lines count from 1. */
export interface HttpFileIssue {
  /**
   * `blocks`: the request would differ, so it is not sent.
   * `note`: only what happens around the request differs, so it is.
   */
  effect: 'blocks' | 'note';
  /** Stable id, for tests and the JSON report. */
  kind: string;
  line: number;
  message: string;
  /** It comes in through an `@variable`, so a value from elsewhere for that name avoids it. */
  viaVariable?: true;
}

/** `@name = value`. The value keeps its `{{tokens}}`; it is worked out for each send. */
export interface HttpFileVariable {
  name: string;
  value: string;
  line: number;
}

/** `< path` (sent as it is) or `<@ path` (its variables are replaced). */
export interface HttpFileInclude {
  path: string;
  expand: boolean;
  encoding?: string;
  line: number;
  /** The file's bytes in base64, once `readFileBodies` has read it. */
  content?: string;
}

export type HttpFileBodyPart = { text: string } | HttpFileInclude;

export interface HttpFileRequest {
  /** `# @name`, else the `###` title, else "Request N". */
  name: string;
  /** `# @name` only: what `{{refName.response…}}` uses. */
  refName?: string;
  lines: { start: number; request: number; end: number };
  method: string;
  url: string;
  headers: Array<{ name: string; value: string; line: number }>;
  /** In the order written. One text part for a plain body, none without a body. */
  body: HttpFileBodyPart[];
  scripts: HttpFileScripts;
  settings: { followRedirects?: false; disableCookieJar?: true; encodeUrlAutomatically?: false };
  issues: HttpFileIssue[];
}

export interface HttpFileScripts {
  /** Written against `rs.` or `pm.`: they run in the sandbox. */
  pre?: string;
  test?: string;
  /** Written for another tool. Never run; the app's importer keeps the text. */
  foreignPre?: string;
  foreignTest?: string;
}

export interface HttpFileDocument {
  variables: HttpFileVariable[];
  requests: HttpFileRequest[];
  /** Not tied to one request. */
  issues: HttpFileIssue[];
}
