// Launch the unpacked desktop app and require it to reach a loaded window
// without an uncaught main-process exception. RESTURA_SMOKE=1 makes the app
// print `restura-smoke-ready` and exit 0 after the main frame loads.
//
// Usage: node scripts/smoke-packaged-electron.mjs [path-to-binary]
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { smokeElectron } from './smoke-electron.mjs';

function findBinaries(dir, found) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'Restura.app') {
        const mac = path.join(full, 'Contents', 'MacOS', 'Restura');
        if (existsSync(mac)) found.push(mac);
        continue;
      }
      findBinaries(full, found);
      continue;
    }
    if (entry.name === 'restura' || entry.name === 'Restura.exe') found.push(full);
  }
}

function packagedBinary() {
  const explicit = process.argv[2];
  if (explicit) return path.resolve(explicit);
  const found = [];
  findBinaries(path.join(process.cwd(), 'dist', 'installers'), found);
  if (found.length === 0) {
    console.error('::error::no packaged Restura binary under dist/installers');
    process.exit(1);
  }
  return found[0];
}

await smokeElectron(packagedBinary(), 'packaged');
