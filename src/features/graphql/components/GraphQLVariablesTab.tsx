import { CodeEditorSkeleton } from '@/components/shared/CodeEditorSkeleton';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import { markVariablesEdited } from '../lib/variablesEdited';

const CodeEditor = lazyComponent(
  () => import('@/components/shared/CodeEditor'),
  <CodeEditorSkeleton className="h-full rounded-none border-0" />
);

/** The full-height variables editor; shares its Monaco model with the strip under the query. */
export function GraphQLVariablesTab({
  tabId,
  value,
  onChange,
}: {
  tabId: string | undefined;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="h-full overflow-hidden bg-sp-code">
      <CodeEditor
        frameless
        value={value}
        onChange={(next) => {
          markVariablesEdited(tabId);
          onChange(next);
        }}
        language="json"
        height="100%"
        ariaLabel="GraphQL variables"
        formatOnMount={false}
        {...(tabId ? { path: `tab-${tabId}-graphql-variables`, modelOwner: tabId } : {})}
      />
    </div>
  );
}
