/** Every agent change, refusal and send, with Undo (Settings → MCP Server). */

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/shared/utils';
import { undoActivity } from '../../lib/runtime';
import { type ActivityEntry, useMcpServerRuntimeStore } from '../../store/useMcpServerRuntimeStore';
import type { SettingsPrimitives } from './primitives';

const STATUS_STYLE: Record<ActivityEntry['status'], string> = {
  applied: 'text-sp-text',
  denied: 'text-warning',
  refused: 'text-sp-muted',
  failed: 'text-danger',
  undone: 'text-sp-muted line-through',
};

const STATUS_LABEL: Partial<Record<ActivityEntry['status'], string>> = {
  denied: 'Denied',
  refused: 'Refused',
  failed: 'Failed',
  undone: 'Undone',
};

const FIRST_ENTRIES = 10;
const MAX_ENTRIES = 50;

export function ActivityLog({ Group }: Pick<SettingsPrimitives, 'Group'>) {
  const activity = useMcpServerRuntimeStore((s) => s.activity);
  const [showAll, setShowAll] = useState(false);
  if (activity.length === 0) return null;
  return (
    <Group label="Activity">
      <ul className="divide-y divide-sp-line" data-testid="mcp-activity">
        {activity.slice(0, showAll ? MAX_ENTRIES : FIRST_ENTRIES).map((entry) => (
          <li key={entry.id} className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0">
              <div className={cn('truncate text-sp-13', STATUS_STYLE[entry.status])}>
                {entry.summary}
              </div>
              <div className="flex gap-3 text-sp-12 text-sp-muted">
                {STATUS_LABEL[entry.status] && (
                  <span className="shrink-0">{STATUS_LABEL[entry.status]}</span>
                )}
                <span className="shrink-0">{new Date(entry.at).toLocaleTimeString()}</span>
                {entry.client && <span className="shrink-0">{entry.client}</span>}
                {entry.detail && <span className="truncate">{entry.detail}</span>}
              </div>
            </div>
            {entry.undoable && (
              <Button
                variant="outline"
                size="sm"
                aria-label={`Undo ${entry.summary}`}
                onClick={() => {
                  void undoActivity(entry.id).then((result) =>
                    result.ok
                      ? toast.success('Change undone')
                      : toast.error('Could not undo', { description: result.error })
                  );
                }}
              >
                Undo
              </Button>
            )}
          </li>
        ))}
      </ul>
      {!showAll && activity.length > FIRST_ENTRIES && (
        <Button variant="ghost" size="sm" className="mt-1" onClick={() => setShowAll(true)}>
          Show more
        </Button>
      )}
    </Group>
  );
}
