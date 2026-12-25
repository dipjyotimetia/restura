/**
 * One multipart / urlencoded field of an Insomnia body (`body.params`). A file
 * field carries `type: 'file'` and its `fileName`; its bytes are not portable.
 */
export interface InsomniaBodyParam {
  name: string;
  value: string;
  disabled?: boolean;
  type?: 'file';
  fileName?: string;
  description?: string;
}

// Insomnia Collection Format (simplified)
export interface InsomniaResource {
  _id: string;
  _type: string;
  name?: string;
  description?: string;
  method?: string;
  url?: string;
  headers?: Array<{
    name: string;
    value: string;
    disabled?: boolean;
    description?: string;
  }>;
  parameters?: Array<{
    name: string;
    value: string;
    disabled?: boolean;
    description?: string;
  }>;
  /** `mimeType` is absent on a `grpc_request` body (`{ text }`). */
  body?: {
    mimeType?: string;
    /** The local file of an `application/octet-stream` body. */
    fileName?: string;
    text: string;
    params?: InsomniaBodyParam[];
  };
  authentication?: {
    /** Absent for no-auth — Insomnia's native export uses an empty object. */
    type?: string;
    [key: string]: unknown;
  };
  parentId?: string;
  data?: Record<string, unknown>; // For environment variables
  /** Values for the URL's `:name` segments. */
  pathParameters?: Array<{ name: string; value: string }>;
  /** Folder-level environment (`request_group`). */
  environment?: Record<string, unknown>;
  /** Position among siblings, ascending. */
  metaSortKey?: number;
  /** Insomnia 8+ pre-request script (runs before request is sent) */
  preRequestScript?: string;
  /** Insomnia 8+ after-response script (semantically equivalent to "tests") */
  afterResponseScript?: string;
  /** `grpc_request`: `/pkg.Service/Method`, its `proto_file` id, metadata rows. */
  protoMethodName?: string;
  protoFileId?: string;
  metadata?: Array<{ name: string; value: string; disabled?: boolean }>;
  reflectionApi?: { enabled: boolean; url: string; apiKey: string; module: string };
  /** `proto_file` source text. */
  protoText?: string;
  /** `websocket_payload`: message text and its mime type. */
  value?: string;
  mode?: string;
}

export interface InsomniaCollection {
  _type: string;
  __export_format: number;
  __export_date?: string;
  __export_source?: string;
  resources: InsomniaResource[];
}

// Insomnia v5 format (Insomnia 2024+). YAML/JSON, nested instead of the flat
// v4 `resources[]`+`parentId` graph: folders carry `children`, environments
// live under a top-level `environments` object. Request-level fields mirror v4.
export interface InsomniaV5Item {
  name?: string;
  meta?: Record<string, unknown>;
  // Request fields (absent on folders)
  url?: string;
  method?: string;
  headers?: Array<{ name: string; value: string; disabled?: boolean }>;
  parameters?: Array<{ name: string; value: string; disabled?: boolean }>;
  body?: {
    mimeType?: string;
    /** The local file of an `application/octet-stream` body. */
    fileName?: string;
    text?: string;
    params?: InsomniaBodyParam[];
  };
  authentication?: {
    type?: string;
    [key: string]: unknown;
  };
  scripts?: { preRequest?: string; afterResponse?: string };
  pathParameters?: Array<{ name: string; value: string }>;
  /** Folder-level environment. */
  environment?: Record<string, unknown>;
  // Folder field (presence ⇒ folder)
  children?: InsomniaV5Item[];
}

export interface InsomniaV5Environments {
  name?: string;
  data?: Record<string, unknown>;
  subEnvironments?: Array<{ name?: string; data?: Record<string, unknown> }>;
}

export interface InsomniaV5Document {
  type: string; // e.g. "collection.insomnia.rest/5.0"
  name?: string;
  meta?: Record<string, unknown>;
  collection?: InsomniaV5Item[];
  environments?: InsomniaV5Environments;
}

// OpenAPI/Swagger Types
export interface OpenAPIDocument {
  openapi?: string; // OpenAPI 3.x
  swagger?: string; // Swagger 2.0
  info: OpenAPIInfo;
  servers?: OpenAPIServer[];
  host?: string; // Swagger 2.0
  basePath?: string; // Swagger 2.0
  schemes?: string[]; // Swagger 2.0
  paths: Record<string, OpenAPIPathItem>;
  components?: OpenAPIComponents;
  definitions?: Record<string, OpenAPISchema>; // Swagger 2.0
  securityDefinitions?: Record<string, OpenAPISecurityScheme>; // Swagger 2.0
  consumes?: string[]; // Swagger 2.0 — default request media types
  /** Root security requirement; operations inherit it unless they set their own. */
  security?: Array<Record<string, string[]>>;
  tags?: OpenAPITag[];
}

export interface OpenAPIInfo {
  title: string;
  description?: string;
  version: string;
}

export interface OpenAPIServer {
  url: string;
  description?: string;
  variables?: Record<string, OpenAPIServerVariable>;
}

export interface OpenAPIServerVariable {
  default: string;
  enum?: string[];
  description?: string;
}

export interface OpenAPITag {
  name: string;
  description?: string;
}

export interface OpenAPIPathItem {
  get?: OpenAPIOperation;
  post?: OpenAPIOperation;
  put?: OpenAPIOperation;
  delete?: OpenAPIOperation;
  patch?: OpenAPIOperation;
  options?: OpenAPIOperation;
  head?: OpenAPIOperation;
  trace?: OpenAPIOperation;
  /** Overrides the document's `servers`. */
  servers?: OpenAPIServer[];
  parameters?: OpenAPIParameter[];
}

export interface OpenAPIOperation {
  operationId?: string;
  summary?: string;
  description?: string;
  tags?: string[];
  parameters?: OpenAPIParameter[];
  requestBody?: OpenAPIRequestBody;
  responses?: Record<string, OpenAPIResponse>;
  security?: Array<Record<string, string[]>>;
  /** Overrides the path's and the document's `servers`. */
  servers?: OpenAPIServer[];
  consumes?: string[]; // Swagger 2.0 — overrides the document's `consumes`
  deprecated?: boolean;
}

export interface OpenAPIParameter {
  name: string;
  in: 'query' | 'header' | 'path' | 'cookie' | 'body' | 'formData';
  description?: string;
  required?: boolean;
  schema?: OpenAPISchema;
  type?: string; // Swagger 2.0
  default?: unknown;
  example?: unknown;
  examples?: Record<string, { value?: unknown }>;
  /** Serialization of an array (OpenAPI 3): `form` with `explode` is one `key=value` each. */
  style?: string;
  explode?: boolean;
  collectionFormat?: string; // Swagger 2.0
  enum?: unknown[]; // Swagger 2.0
  items?: OpenAPISchema; // Swagger 2.0
}

export interface OpenAPIRequestBody {
  description?: string;
  required?: boolean;
  content?: Record<string, OpenAPIMediaType>;
}

export interface OpenAPIMediaType {
  schema?: OpenAPISchema;
  example?: unknown;
  examples?: Record<string, { value: unknown }>;
}

export interface OpenAPIResponse {
  description?: string;
  content?: Record<string, OpenAPIMediaType>;
}

export interface OpenAPISchema {
  type?: string;
  format?: string;
  properties?: Record<string, OpenAPISchema>;
  items?: OpenAPISchema;
  required?: string[];
  example?: unknown;
  default?: unknown;
  enum?: unknown[];
  $ref?: string;
  description?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  allOf?: OpenAPISchema[];
  oneOf?: OpenAPISchema[];
  anyOf?: OpenAPISchema[];
  nullable?: boolean;
  readOnly?: boolean;
}

export interface OpenAPIComponents {
  schemas?: Record<string, OpenAPISchema>;
  securitySchemes?: Record<string, OpenAPISecurityScheme>;
}

export interface OpenAPISecurityScheme {
  type: string;
  name?: string;
  in?: string;
  scheme?: string;
  bearerFormat?: string;
  flows?: Record<string, unknown>;
}
