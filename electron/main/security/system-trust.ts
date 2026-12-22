import * as tls from 'node:tls';
import { Worker } from 'node:worker_threads';
import { createLogger } from '@shared/runtime/logger';

/**
 * Trust the operating system's certificate store in the main process.
 *
 * Node verifies against the Mozilla roots it was built with, so a company root
 * that IT installs on every machine (an internal CA, or a TLS-inspecting proxy)
 * is unknown to it, while browsers on the same machine accept it. The OS roots
 * are added to Node's own; a custom CA in Settings still replaces both.
 */

const log = createLogger('system-trust');

/** Off the main thread: macOS evaluates the trust of each certificate in turn. */
function readSystemCertificates(): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      `const { parentPort } = require('node:worker_threads');
       parentPort.postMessage(require('node:tls').getCACertificates('system'));`,
      { eval: true }
    );
    worker.once('message', (certificates: string[]) => {
      resolve(certificates);
      void worker.terminate();
    });
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('The certificate store reader stopped early')));
  });
}

/** Never throws: without the OS store, Node's own roots stay in force. */
export async function trustSystemCertificates(
  read: () => Promise<string[]> = readSystemCertificates
): Promise<void> {
  try {
    const system = await read();
    if (system.length === 0) return;
    tls.setDefaultCACertificates([...tls.getCACertificates('default'), ...system]);
    log.info('trusting the system certificate store', { certificates: system.length });
  } catch (error) {
    log.warn('system certificate store unavailable', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
