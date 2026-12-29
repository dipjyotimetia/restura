import type { AuthConfig } from './auth';
import type { KeyValue } from './common';
import type { FormDataItem, RequestBody } from './http';

/** A row as the import made it. Its id says nothing about the spec. */
export type ImportedRow = Omit<KeyValue, 'id'>;

/** The parts of a request that an OpenAPI import fills in, as it filled them in. */
export interface ImportedOperationRequest {
  name: string;
  method: string;
  url: string;
  headers: ImportedRow[];
  params: ImportedRow[];
  body: Omit<RequestBody, 'formData'> & { formData?: Omit<FormDataItem, 'id'>[] };
  auth: AuthConfig;
}

export interface ImportedOperation {
  /** The request made for it. No item has this id once the user deleted that request. */
  itemId: string;
  /** Method and path template as the spec writes them. */
  method: string;
  path: string;
  operationId?: string;
  request: ImportedOperationRequest;
  /** A later spec no longer has the operation. Its request stays, marked in the sidebar. */
  gone?: boolean;
}

/**
 * What the last imported OpenAPI spec said. The next import of that spec
 * compares three versions (this one, the user's and the new one) to tell the
 * user's edits from the spec's changes.
 */
export interface OpenApiImport {
  /** `info.title`: finds the collection again after it was renamed. */
  title: string;
  description?: string;
  variables: ImportedRow[];
  /** `baseUrl` is a stand-in: the spec names no absolute server. */
  placeholderServer?: boolean;
  operations: ImportedOperation[];
}
