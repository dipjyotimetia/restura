import { Button } from '@/components/ui/button';

/** Empty collections, history and workflows tabs: what is missing and, if there is one, the way to add it. */
export function SidebarEmptyState({
  title,
  action,
}: {
  title: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="flex flex-col items-center gap-3 px-3 py-10 text-center text-sp-12 text-sp-muted">
      <p>{title}</p>
      {action && (
        <Button variant="outline" size="sm" onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </div>
  );
}
