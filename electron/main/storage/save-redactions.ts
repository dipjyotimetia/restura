/** What a directory save leaves out of the files, for the log and the save result. */

import { createLogger } from '@shared/runtime/logger';
import { countBlankedAddresses } from '@shared/secrets/broker-preset-redaction';
import {
  countCollectionInlineSecrets,
  countVariableSecrets,
} from '@shared/secrets/collection-redaction';
import { countRequestSecrets } from '@shared/secrets/request-secret-slots';
import type { Collection, CollectionRequest } from '@shared/types';
import { authHasPlaintextSecret } from '../security/collection-export-redactor';
import type { SaveContent } from './collection-save-content';

const log = createLogger('collections');

interface FileKeyValue {
  id: string;
  key: string;
  value: string;
  enabled?: boolean;
  description?: string;
}

interface FileRequest {
  id: string;
  type: string;
  headers?: FileKeyValue[];
  params?: FileKeyValue[];
  metadata?: FileKeyValue[];
  [key: string]: unknown;
}

interface FileCollectionItem {
  id?: string;
  type: 'folder' | 'request';
  name: string;
  description?: string;
  request?: FileRequest;
  items?: FileCollectionItem[];
}

export interface FileCollection {
  id: string;
  name: string;
  description?: string;
  items: FileCollectionItem[];
  auth?: unknown;
  variables?: FileKeyValue[];
}

/** What `redactCollectionSecrets` removes from a directory save. Names only, never values. */
export interface SaveRedactionNotices {
  /** Items holding auth, URL, broker or passthrough credentials that are not written. */
  credentialsRemovedFrom: string[];
  /** Kafka / MQTT presets with an address that reloads empty and needs re-entering. */
  addressesBlankedIn: string[];
  /** Items whose file on disk held a credential, which this save took out. */
  removedFromFile?: string[];
}

const NOTHING_IN_FILES = { secretsInFile: new Set<string>(), secretsRemovedFrom: [] };

/** A shape the counters cannot read is reported, and never fails the save it warns about. */
function countOrAssumeOne(count: () => number): number {
  try {
    return count();
  } catch {
    return 1;
  }
}

export function describeSaveRedactions(
  collection: FileCollection,
  {
    secretsInFile,
    secretsRemovedFrom,
  }: Pick<SaveContent, 'secretsInFile' | 'secretsRemovedFrom'> = NOTHING_IN_FILES
): SaveRedactionNotices {
  const credentialsRemovedFrom: string[] = [];
  const addressesBlankedIn: string[] = [];
  if (
    !secretsInFile.has('') &&
    (authHasPlaintextSecret(collection.auth) || countVariableSecrets(collection) > 0)
  ) {
    credentialsRemovedFrom.push('<collection>');
  }
  const visit = (items: FileCollectionItem[]): void => {
    for (const item of items) {
      const request = item.request as CollectionRequest | undefined;
      const inRequest =
        item.type === 'request' && request
          ? countOrAssumeOne(() => countRequestSecrets(request))
          : 0;
      if (
        !secretsInFile.has(item.id ?? '') &&
        (inRequest > 0 ||
          authHasPlaintextSecret((item as { auth?: unknown }).auth) ||
          countVariableSecrets(item) > 0)
      ) {
        credentialsRemovedFrom.push(item.name);
      }
      if (
        item.type === 'request' &&
        request &&
        countOrAssumeOne(() => countBlankedAddresses(request)) > 0
      ) {
        addressesBlankedIn.push(item.name);
      }
      if (item.items?.length) visit(item.items);
    }
  };
  visit(collection.items);
  // Passthrough bags and contract specs are not per-request.
  if (
    credentialsRemovedFrom.length === 0 &&
    secretsInFile.size === 0 &&
    countOrAssumeOne(() => countCollectionInlineSecrets(collection as unknown as Collection)) > 0
  ) {
    credentialsRemovedFrom.push('<collection>');
  }
  return {
    credentialsRemovedFrom,
    addressesBlankedIn,
    ...(secretsRemovedFrom.length > 0 && { removedFromFile: secretsRemovedFrom }),
  };
}

/** For operators; the renderer gets the same names in the save result. */
export function logSaveRedactions({
  credentialsRemovedFrom,
  addressesBlankedIn,
}: SaveRedactionNotices): void {
  if (credentialsRemovedFrom.length > 0) {
    log.warn('plaintext credentials not written on save — re-enter after import', {
      offenders: credentialsRemovedFrom,
    });
  }
  if (addressesBlankedIn.length > 0) {
    log.warn('broker / registry address saved blank — re-enter it without credentials', {
      offenders: addressesBlankedIn,
    });
  }
}
