import { useEffect, useMemo, useState } from 'react';
import { LogEmpty } from '@/components/shared/messageLog/LogParts';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { McpArgumentField } from '@/features/mcp/components/McpArgumentField';
import {
  expandUriTemplate,
  getUriTemplateVariables,
  isOptionalUriTemplateVariable,
} from '@/features/mcp/lib/uriTemplate';
import type { McpResourceTemplateDescriptor } from '@/types';

interface McpTemplateFormProps {
  template: McpResourceTemplateDescriptor | null;
  /** Reads the fully expanded resource URI. */
  onRead: (uri: string) => Promise<void>;
  /**
   * `completion/complete` for a template variable (`ref/resource`); omitted
   * when the server lacks the `completions` capability.
   */
  onComplete?: (
    uriTemplate: string,
    argument: { name: string; value: string },
    context: Record<string, string>
  ) => Promise<string[]>;
}

/** URI-template parameter form: one field per variable, live preview, Read of the expanded URI. */
export function McpTemplateForm({ template, onRead, onComplete }: McpTemplateFormProps) {
  const uriTemplate = template?.uriTemplate;
  const names = useMemo(
    () => (uriTemplate ? getUriTemplateVariables(uriTemplate) : []),
    [uriTemplate]
  );
  const [values, setValues] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);

  // Switching templates starts from a blank form.
  useEffect(() => {
    setValues({});
    setErrors({});
  }, [uriTemplate]);

  if (!template || !uriTemplate) {
    return (
      <div className="min-h-0 flex-1">
        <LogEmpty>Choose a template.</LogEmpty>
      </div>
    );
  }

  const provided = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ''));
  const preview = expandUriTemplate(uriTemplate, provided);

  const handleRead = async () => {
    const nextErrors: Record<string, string> = {};
    for (const name of names) {
      if (!values[name] && !isOptionalUriTemplateVariable(uriTemplate, name)) {
        nextErrors[name] = 'This field is required.';
      }
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    setRunning(true);
    try {
      await onRead(preview);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center justify-between gap-2 px-3 h-10 shrink-0">
        <span className="font-mono font-semibold text-sp-13 text-sp-text truncate">
          {template.name}
        </span>
        <Button size="sm" onClick={handleRead} loading={running} className="shrink-0">
          Read resource
        </Button>
      </div>
      <ScrollArea fitWidth className="flex-1 min-h-0">
        <div className="space-y-4 px-3 pb-3">
          {template.description && (
            <p className="text-sp-12 text-sp-muted">{template.description}</p>
          )}
          <div className="space-y-1">
            <div className="sp-label">URI</div>
            <code
              data-testid="mcp-template-preview"
              className="block font-mono text-sp-12 text-sp-text break-all"
            >
              {preview}
            </code>
          </div>
          {names.length === 0 ? (
            <p className="text-sp-12 text-sp-muted">This template has no parameters.</p>
          ) : (
            names.map((name) => (
              <McpArgumentField
                key={name}
                field={{
                  name,
                  type: 'string',
                  required: !isOptionalUriTemplateVariable(uriTemplate, name),
                  isComplex: false,
                }}
                value={values[name] ?? ''}
                error={errors[name]}
                onChange={(value) => {
                  setValues((current) => ({ ...current, [name]: value }));
                  setErrors((current) => {
                    const { [name]: _removed, ...rest } = current;
                    return rest;
                  });
                }}
                complete={
                  onComplete
                    ? (value) => {
                        const { [name]: _self, ...context } = provided;
                        return onComplete(uriTemplate, { name, value }, context);
                      }
                    : undefined
                }
              />
            ))
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
