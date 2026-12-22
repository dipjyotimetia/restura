'use client';

import { FileText } from 'lucide-react';
import { v4 as uuidv4 } from 'uuid';
import { CodeEditorSkeleton } from '@/components/shared/CodeEditorSkeleton';
import { patchFormDataItemOnTab, writeBinaryBodyToTab } from '@/features/http/lib/tabBodyWrites';
import { useVariableStatus } from '@/hooks/useVariableStatus';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import { urlEncodedItems } from '@/lib/shared/urlEncodedBody';
import { useActiveTabField } from '@/store/selectors';
import type { FormDataItem, GraphQLImportedSchema, RequestBody } from '@/types';

const CodeEditor = lazyComponent(
  () => import('@/components/shared/CodeEditor'),
  <CodeEditorSkeleton className="h-full" />
);
const GraphQLBodyEditor = lazyComponent(
  () => import('@/features/graphql/components/GraphQLBodyEditor')
);
const FormDataEditor = lazyComponent(() => import('@/features/http/components/FormDataEditor'));
const BinaryBodyPicker = lazyComponent(() => import('@/features/http/components/BinaryBodyPicker'));
const UrlEncodedEditor = lazyComponent(() => import('@/features/http/components/UrlEncodedEditor'));

/**
 * Whether the editor for this body type fills its container (the Monaco code
 * editor) vs. renders at content height (empty state, GraphQL panel, form-data
 * list, binary picker). Single source of truth for the parent's flex-fill
 * decision — keep in sync with the render branch below.
 */
export function bodyEditorFills(type: RequestBody['type']): boolean {
  // GraphQL fills too: its query editor is `flex-1` and collapses to one line
  // in a content-height container.
  return type !== 'none' && type !== 'form-data' && type !== 'binary';
}

interface RequestBodyEditorProps {
  body: RequestBody;
  onBodyTypeChange: (type: RequestBody['type']) => void;
  onBodyContentChange: (content: string) => void;
  onFormDataChange?: (items: FormDataItem[]) => void;
  onUrlEncodedChange?: (items: FormDataItem[]) => void;
  url?: string;
  /** Imported GraphQL schema of the request (GraphQL bodies only). */
  graphqlSchema?: GraphQLImportedSchema;
  graphqlVariables?: string;
  onGraphQLVariablesChange?: (variables: string) => void;
}

export default function RequestBodyEditor({
  body,
  onBodyContentChange,
  onFormDataChange,
  onUrlEncodedChange,
  url = '',
  graphqlSchema,
  graphqlVariables = '{}',
  onGraphQLVariablesChange,
}: RequestBodyEditorProps) {
  const activeTabId = useActiveTabField((tab) => tab?.id);
  const getVariableStatus = useVariableStatus();

  if (body.type === 'none') {
    return (
      <div className="flex flex-col items-center justify-center py-14 text-center">
        <div className="mb-3 inline-flex items-center justify-center h-10 w-10 rounded-full bg-sp-hover text-sp-dim">
          <FileText size={18} />
        </div>
        <p className="text-sp-13 text-sp-muted font-medium">No body for this request</p>
        <p className="text-sp-11 text-sp-dim mt-1">Pick a body type above to start composing.</p>
      </div>
    );
  }

  if (body.type === 'graphql') {
    return (
      <GraphQLBodyEditor
        query={body.raw || ''}
        variables={graphqlVariables}
        url={url}
        {...(graphqlSchema ? { importedSchema: graphqlSchema } : {})}
        onQueryChange={onBodyContentChange}
        onVariablesChange={onGraphQLVariablesChange || (() => {})}
      />
    );
  }

  if (body.type === 'form-data') {
    return (
      <FormDataEditor
        items={body.formData ?? []}
        onChange={onFormDataChange ?? (() => {})}
        // A picked file is read async: write it to THIS tab, even if another is active by then.
        {...(activeTabId
          ? {
              onItemPatch: (id: string, patch: Partial<FormDataItem>) =>
                patchFormDataItemOnTab(activeTabId, id, patch),
            }
          : {})}
      />
    );
  }

  if (body.type === 'binary') {
    // Keyed per tab (the file name is local state); a picked file is read async,
    // so it is written to THIS tab even if another is active by then.
    return (
      <BinaryBodyPicker
        key={activeTabId}
        base64={body.raw || ''}
        onChange={onBodyContentChange}
        {...(activeTabId
          ? { onFilePicked: (raw: string) => writeBinaryBodyToTab(activeTabId, raw) }
          : {})}
      />
    );
  }

  const editor = (
    <CodeEditor
      frameless
      value={body.raw || ''}
      onChange={onBodyContentChange}
      language={body.type === 'json' ? 'json' : body.type === 'xml' ? 'xml' : 'plaintext'}
      height="100%"
      ariaLabel={
        body.type === 'json'
          ? 'JSON request body'
          : body.type === 'xml'
            ? 'XML request body'
            : 'Raw request body'
      }
      getVariableStatus={getVariableStatus}
      formatOnMount={false}
      {...(activeTabId ? { path: `tab-${activeTabId}-body` } : {})}
      {...(activeTabId ? { modelOwner: activeTabId } : {})}
    />
  );

  if (body.type !== 'x-www-form-urlencoded') return editor;

  return (
    <UrlEncodedEditor
      key={activeTabId}
      items={urlEncodedItems(body, uuidv4)}
      onChange={onUrlEncodedChange ?? (() => {})}
    />
  );
}
