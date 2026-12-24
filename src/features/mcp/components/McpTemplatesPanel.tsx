import { LogEmpty } from '@/components/shared/messageLog/LogParts';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/shared/utils';
import type { McpResourceTemplateDescriptor } from '@/types';

/** Catalog list of `resources/templates/list` entries; selection opens the parameter form. */
export function McpTemplatesPanel({
  templates,
  selected,
  onSelect,
}: {
  templates: McpResourceTemplateDescriptor[];
  selected: string | null;
  onSelect: (uriTemplate: string) => void;
}) {
  if (templates.length === 0) {
    return (
      <LogEmpty>
        No templates
        <span className="mt-1 block text-sp-11-5 text-sp-dim">
          The server exposes no resource templates.
        </span>
      </LogEmpty>
    );
  }
  return (
    <ScrollArea fitWidth className="h-full">
      <div className="p-2 space-y-1">
        {templates.map((template) => {
          const isSelected = selected === template.uriTemplate;
          return (
            <button
              key={template.uriTemplate}
              type="button"
              onClick={() => onSelect(template.uriTemplate)}
              className={cn(
                'w-full text-left rounded-sp-btn px-2.5 py-2 transition-colors',
                isSelected ? 'bg-sp-active' : 'hover:bg-sp-hover'
              )}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-mono font-semibold text-sp-12 text-sp-text truncate">
                  {template.name}
                </span>
              </div>
              <div className="mt-0.5 text-sp-11 font-mono text-sp-dim truncate">
                {template.uriTemplate}
              </div>
              {template.description && (
                <div className="mt-1 text-sp-11-5 text-sp-muted line-clamp-2">
                  {template.description}
                </div>
              )}
            </button>
          );
        })}
      </div>
    </ScrollArea>
  );
}
