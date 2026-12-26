import { Kbd } from '@/components/ui/spatial';
import { FieldGroup, SectionHeader } from '../components/SettingsSectionPrimitives';

interface ShortcutGroup {
  title: string;
  shortcuts: Array<{ keys: string[]; description: string }>;
}

export function ShortcutsSection({ groups }: { groups: ShortcutGroup[] }) {
  return (
    <>
      <SectionHeader title="Shortcuts" />
      {groups.map((group) => (
        <FieldGroup key={group.title} label={group.title}>
          {group.shortcuts.map((s) => (
            <div key={s.description} className="flex items-center justify-between gap-3 py-2">
              <span className="text-sp-13 text-sp-text">{s.description}</span>
              <span className="inline-flex items-center gap-1 shrink-0">
                {s.keys.map((k) => (
                  <Kbd key={k} size="xs">
                    {k}
                  </Kbd>
                ))}
              </span>
            </div>
          ))}
        </FieldGroup>
      ))}
    </>
  );
}
