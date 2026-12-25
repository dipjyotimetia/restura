// Foundational primitives shared across request/collection/settings domains.

// Key-Value Pair
export interface KeyValue {
  id: string;
  key: string;
  value: string;
  enabled: boolean;
  description?: string;
  secret?: boolean;
  /** A query row typed without `=` (`?wsdl`): sent that way while its value is empty. */
  nameOnly?: boolean;
}

export interface MultipartPart {
  id: string;
  contentType: string;
  content: string;
  headers?: Record<string, string>;
}
