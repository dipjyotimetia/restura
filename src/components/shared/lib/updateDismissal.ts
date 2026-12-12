import type { UpdaterStatus } from '../../../../electron/types/electron-api';

/**
 * The key a "Later" / "Not now" click on the update banner is remembered by.
 * The banner stays hidden while the key is unchanged.
 *
 * - `available`, `downloading` and `validating` are one step for the user:
 *   with auto-download on, `available` turns into `downloading` within
 *   moments, so putting off an update must also hide its download. They share
 *   one key per version. `downloading` carries no version, so the caller
 *   passes the last version it saw.
 * - Each error is its own occurrence (`errorSeq` counts error pushes): an
 *   error carries no version, so dismissing one must not hide every later
 *   failure in the session.
 * - Every other state is keyed by state and version, so a repeat push of the
 *   same status doesn't bring a dismissed banner back but a new version does.
 */
export function updateDismissKey(
  status: UpdaterStatus,
  lastVersion: string | undefined,
  errorSeq: number
): string {
  const version = status.version ?? lastVersion ?? '';
  switch (status.state) {
    case 'available':
    case 'downloading':
    case 'validating':
      return `pending:${version}`;
    case 'error':
      return `error:${errorSeq}`;
    default:
      return `${status.state}:${version}`;
  }
}
