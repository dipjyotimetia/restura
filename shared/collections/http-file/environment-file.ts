/**
 * `http-client.env.json`: named environments, `$shared` under each of them. The file
 * belongs to the repository, so nothing in it reads the machine's variables.
 */

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const SHARED = '$shared';

/** Told apart by shape: an object whose values are all objects. */
export function isHttpEnvironmentFile(data: unknown): data is Record<string, Json> {
  return isRecord(data) && Object.keys(data).length > 0 && Object.values(data).every(isRecord);
}

/** Private files that go on top when they sit next to it: JetBrains', then Visual Studio's. */
export function privateEnvironmentFileNames(fileName: string): string[] {
  return [fileName.replace(/\.env\.json$/i, '.private.env.json'), `${fileName}.user`].filter(
    (name) => name !== fileName
  );
}

export interface HttpEnvironment {
  variables: Record<string, string>;
  /** Values from a private file: masked in reports, never shown. */
  secrets: string[];
  /** Names whose value is no text, such as a Key Vault reference, and why they can't be used. */
  unusable: Record<string, string>;
}

/** The environments of the files together, `$shared` left out. */
export function httpEnvironmentNames(files: ReadonlyArray<Record<string, Json>>): string[] {
  return [...new Set(files.flatMap((file) => Object.keys(file)))].filter((n) => n !== SHARED);
}

/** The chosen environment. `privateFiles` go over `file`, the last one on top. */
export function readHttpEnvironment(
  file: Record<string, Json>,
  privateFiles: ReadonlyArray<Record<string, Json>>,
  name: string
): HttpEnvironment {
  const out: HttpEnvironment = { variables: {}, secrets: [], unusable: {} };
  const add = (rows: Json | undefined, secret: boolean) => {
    for (const [key, value] of Object.entries(rows ?? {})) {
      delete out.variables[key];
      delete out.unusable[key];
      if (value === null || value === undefined) continue;
      if (typeof value === 'object') {
        const provider = isRecord(value) ? value.provider : undefined;
        out.unusable[key] =
          typeof provider === 'string'
            ? `"${key}" comes from ${provider}, which Restura can't read`
            : `"${key}" is not a text value in the environment file`;
        continue;
      }
      out.variables[key] = String(value);
      if (secret) out.secrets.push(String(value));
    }
  };
  for (const section of [SHARED, name]) {
    add(file[section], false);
    for (const privateFile of privateFiles) add(privateFile[section], true);
  }
  return out;
}
