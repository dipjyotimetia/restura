import { Badge } from '@/components/ui/badge';
import type { ConsoleEntry, ConsoleFormField } from '@/store/useConsoleStore';

/** The multipart fields of a request. A file shows its name; its bytes are never captured. */
export function FormFieldList({ fields }: { fields: ConsoleFormField[] }) {
  return (
    <div className="bg-sp-surface-lo rounded-sp-card p-3 space-y-1.5 text-xs font-mono">
      {fields.map((field, index) => (
        <div key={`${field.name}-${index}`} className="flex">
          <span className="text-sp-accent font-medium min-w-[120px]">{field.name}</span>
          {field.fileName === undefined ? (
            <span className="text-sp-muted break-all ml-2">{field.value}</span>
          ) : (
            <span className="ml-2 flex min-w-0 items-center gap-1.5 text-sp-muted">
              <Badge variant="outline" className="text-sp-11 px-1 py-0">
                file
              </Badge>
              <span className="break-all">{field.fileName}</span>
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * The request body parts that are not plain text: multipart fields and the note
 * for a binary upload. Renders nothing for a text body, which gets the editor.
 */
export function StructuredRequestBody({ request }: { request: ConsoleEntry['request'] }) {
  if (request.formData && request.formData.length > 0) {
    return (
      <div className="space-y-2">
        <h4 className="text-xs font-semibold text-muted-foreground">
          Form Data
          <Badge variant="secondary" className="ml-2 text-sp-11">
            {request.formData.length}
          </Badge>
        </h4>
        <FormFieldList fields={request.formData} />
      </div>
    );
  }
  if (request.bodyType === 'binary') {
    return (
      <div className="space-y-2">
        <h4 className="text-xs font-semibold text-muted-foreground">Request Body</h4>
        <p className="text-xs text-muted-foreground">
          A file was sent. The console doesn't keep file contents.
        </p>
      </div>
    );
  }
  return null;
}
