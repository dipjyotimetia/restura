import * as os from 'node:os';
import * as path from 'node:path';

/** A path the app may not open: say which it may, since it can be typed. */
export function outsideAllowedFolder(): string {
  const home = os.homedir();
  return `Restura can’t open this path. Type the full path of a folder inside your home folder, such as ${path.join(home, 'collections')}, or use Browse to choose a folder elsewhere.`;
}

/** Why a folder without an opencollection.yml does not open. */
export function noCollectionInFolder(directoryPath: string, exists: boolean): string {
  return exists
    ? 'This folder holds no collection: it has no opencollection.yml or opencollection.yaml file.'
    : `This folder does not exist: ${directoryPath}`;
}
