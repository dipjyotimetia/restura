/** Per-collection and per-environment agent access (Settings → MCP Server). */

import {
  type CollectionConsentLevel,
  type EnvironmentConsentLevel,
  getConsentLevel,
  getEnvironmentConsentLevel,
  setCollectionConsent,
  setEnvironmentConsent,
  setEnvironmentExecutable,
} from '@shared/mcp-server/consent';
import type { McpServerSettings } from '@shared/mcp-server/settings';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { updateMcpConsentFresh } from '../../lib/settings';
import { LevelSelect, type SettingsPrimitives } from './primitives';

const COLLECTION_LEVELS: Array<{ value: CollectionConsentLevel; label: string }> = [
  { value: 'hidden', label: 'Hidden' },
  { value: 'read-only', label: 'Read' },
  { value: 'edit', label: 'Read and edit' },
  { value: 'full', label: 'Full (send)' },
];

const ENVIRONMENT_LEVELS: Array<{ value: EnvironmentConsentLevel; label: string }> = [
  { value: 'hidden', label: 'Hidden' },
  { value: 'read-only', label: 'Read' },
  { value: 'edit', label: 'Read and edit' },
];

/** Rows shown before "Show more". */
const FIRST_ITEMS = 10;

function ShowMore({ onClick }: { onClick: () => void }) {
  return (
    <div className="pt-1">
      <Button variant="ghost" size="sm" onClick={onClick}>
        Show more
      </Button>
    </div>
  );
}

export function AccessGroups({
  settings,
  Group,
  Row,
}: SettingsPrimitives & { settings: McpServerSettings }) {
  const collections = useCollectionStore((s) => s.collections);
  const environments = useEnvironmentStore((s) => s.environments);
  const [allCollections, setAllCollections] = useState(false);
  const [allEnvironments, setAllEnvironments] = useState(false);
  const { consent } = settings;
  // An item with access of its own is never folded away.
  const shownCollections = collections.filter(
    ({ id }, i) => allCollections || i < FIRST_ITEMS || id in consent.perCollection
  );
  const shownEnvironments = environments.filter(
    ({ id }, i) =>
      allEnvironments ||
      i < FIRST_ITEMS ||
      consent.perEnvironment?.[id] !== undefined ||
      consent.executableEnvironments?.[id] === true
  );
  return (
    <>
      <Group label="Collections agents may use">
        <Row
          label="New collections"
          help="Access for collections without their own setting."
          control={
            <LevelSelect
              value={settings.consent.defaultLevel}
              options={COLLECTION_LEVELS}
              ariaLabel="Default access for collections"
              onChange={(level) =>
                void updateMcpConsentFresh((c) => ({ ...c, defaultLevel: level }))
              }
            />
          }
        />
        {shownCollections.map((collection) => (
          <Row
            key={collection.id}
            label={collection.name}
            control={
              <LevelSelect
                value={getConsentLevel(settings.consent, collection.id)}
                options={COLLECTION_LEVELS}
                ariaLabel={`Agent access for collection ${collection.name}`}
                onChange={(level) =>
                  void updateMcpConsentFresh((c) => setCollectionConsent(c, collection.id, level))
                }
              />
            }
          />
        ))}
        {shownCollections.length < collections.length && (
          <ShowMore onClick={() => setAllCollections(true)} />
        )}
      </Group>

      <Group label="Environments agents may use">
        <Row
          label="New environments"
          help="Access for environments without their own setting. To create one, an agent needs Read and edit here or on one environment."
          control={
            <LevelSelect
              value={settings.consent.environmentsDefaultLevel ?? 'hidden'}
              options={ENVIRONMENT_LEVELS}
              ariaLabel="Default access for environments"
              onChange={(level) =>
                void updateMcpConsentFresh((c) => ({ ...c, environmentsDefaultLevel: level }))
              }
            />
          }
        />
        {shownEnvironments.map((environment) => {
          const executable = settings.consent.executableEnvironments?.[environment.id] === true;
          const level = getEnvironmentConsentLevel(settings.consent, environment.id);
          return (
            <Row
              key={environment.id}
              label={environment.name}
              note={
                <>
                  <label className="inline-flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={executable}
                      aria-label={`Agents may send with ${environment.name}`}
                      onChange={(e) => {
                        // Read now: the update runs after an await, by when React
                        // has put the controlled box back to its old value.
                        const { checked } = e.target;
                        void updateMcpConsentFresh((c) =>
                          setEnvironmentExecutable(c, environment.id, checked)
                        );
                      }}
                    />
                    Agents may send with this environment
                  </label>
                  {executable && /prod/i.test(environment.name) && (
                    <span className="block text-warning">This looks like production.</span>
                  )}
                  {executable && level === 'hidden' && (
                    <span className="block text-warning">
                      Sending has no effect while access is Hidden.
                    </span>
                  )}
                </>
              }
              control={
                <LevelSelect
                  value={level}
                  options={ENVIRONMENT_LEVELS}
                  ariaLabel={`Agent access for environment ${environment.name}`}
                  onChange={(next) =>
                    void updateMcpConsentFresh((c) =>
                      setEnvironmentConsent(c, environment.id, next)
                    )
                  }
                />
              }
            />
          );
        })}
        {shownEnvironments.length < environments.length && (
          <ShowMore onClick={() => setAllEnvironments(true)} />
        )}
      </Group>
    </>
  );
}
