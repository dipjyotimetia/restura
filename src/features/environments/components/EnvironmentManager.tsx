import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { v4 as uuidv4 } from 'uuid';
import { useShallow } from 'zustand/react/shallow';
import { withErrorBoundary } from '@/components/shared/ErrorBoundary';
import { InlineConfirm } from '@/components/shared/InlineConfirm';
import KeyValueEditor from '@/components/shared/KeyValueEditor';
import { Button } from '@/components/ui/button';
import { ReturnFocusDialogContent } from '@/components/ui/returnFocus';
import { HelpTip } from '@/components/ui/spatial';
import { EnvDetailHeader, EnvDot } from '@/features/environments/components/EnvDetailHeader';
import { GlobalsPanel } from '@/features/environments/components/GlobalsPanel';
import { RailPin } from '@/features/environments/components/RailPin';
import { ScopeInspector } from '@/features/environments/components/ScopeInspector';
import { useVariableFileExport } from '@/features/environments/hooks/useVariableFileExport';
import { envColorFor } from '@/features/environments/lib/envColor';
import { envHostHint } from '@/features/environments/lib/envHint';
import { cn } from '@/lib/shared/utils';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import type { Environment, KeyValue } from '@/types';
import { duplicateEnvironment, subEnvironmentDeleteRefusal } from '../lib/environmentActions';
import { useShownEnvironment } from '../lib/showEnvironment';

interface EnvironmentManagerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface EnvRowProps {
  env: Environment;
  isSubEnvironment?: boolean;
  isSelected: boolean;
  isActive: boolean;
  onSelect: () => void;
  onDelete: () => void;
}

function EnvRow({ env, isSubEnvironment, isSelected, isActive, onSelect, onDelete }: EnvRowProps) {
  const host = envHostHint(env);

  return (
    <div
      className={cn(
        'group relative flex items-center gap-0.5 rounded-sp-btn',
        isSubEnvironment && 'ml-3 pl-4',
        isSelected ? 'bg-sp-active' : 'hover:bg-sp-hover'
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-current={isSelected ? 'true' : undefined}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-sp-btn px-2.5 py-2 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
      >
        <EnvDot color={envColorFor(env)} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sp-12-5 text-sp-text">
            {env.name}
            {isSubEnvironment && <span className="sr-only"> (sub-environment)</span>}
          </span>
          {host && (
            <span className="block truncate font-mono text-sp-11 text-sp-muted">{host}</span>
          )}
        </span>
        {isActive && <span className="shrink-0 text-sp-11 text-sp-accent">Active</span>}
      </button>
      <button
        type="button"
        aria-label={`Delete ${env.name}`}
        onClick={onDelete}
        className={cn(
          'opacity-0 pointer-coarse:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity shrink-0 mr-1',
          'inline-flex items-center justify-center size-6 rounded-sp-btn',
          'text-sp-muted hover:text-danger hover:bg-sp-surface',
          'focus:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent'
        )}
      >
        <Trash2 size={12} aria-hidden="true" />
      </button>
    </div>
  );
}

const STARTER_NAMES = ['Local', 'Staging', 'Production'];

interface EmptyStateProps {
  onCreate: (name: string, blank?: boolean) => void;
  onOpenView: (view: 'globals' | 'scope') => void;
}

function EmptyState({ onCreate, onOpenView }: EmptyStateProps) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-6 px-8 py-10">
      <h2 className="text-sp-16 font-semibold text-sp-text">No environments yet</h2>
      <div className="flex flex-col items-center gap-3">
        <Button onClick={() => onCreate('New environment', true)}>Create blank environment</Button>
        <div className="flex flex-wrap justify-center gap-2">
          {STARTER_NAMES.map((name) => (
            <Button key={name} variant="outline" onClick={() => onCreate(name)}>
              <EnvDot color={envColorFor({ id: '', name })} />
              {name}
            </Button>
          ))}
        </div>
      </div>
      <div className="flex gap-1">
        <Button variant="ghost" size="sm" onClick={() => onOpenView('globals')}>
          Edit globals
        </Button>
        <Button variant="ghost" size="sm" onClick={() => onOpenView('scope')}>
          Variables in scope
        </Button>
      </div>
    </div>
  );
}

function EnvironmentManager({ open, onOpenChange }: EnvironmentManagerProps) {
  const {
    environments,
    activeEnvironmentId,
    addEnvironment,
    updateEnvironment,
    removeEnvironment,
    setActiveEnvironment,
    addVariable,
    updateVariable,
    removeVariable,
    createNewEnvironment,
  } = useEnvironmentStore(
    useShallow((s) => ({
      environments: s.environments,
      activeEnvironmentId: s.activeEnvironmentId,
      addEnvironment: s.addEnvironment,
      updateEnvironment: s.updateEnvironment,
      removeEnvironment: s.removeEnvironment,
      setActiveEnvironment: s.setActiveEnvironment,
      addVariable: s.addVariable,
      updateVariable: s.updateVariable,
      removeVariable: s.removeVariable,
      createNewEnvironment: s.createNewEnvironment,
    }))
  );

  const [selectedEnvId, setSelectedEnvId] = useState<string | null>(
    activeEnvironmentId || environments[0]?.id || null
  );
  const [searchQuery, setSearchQuery] = useState('');
  // Detail pane: an environment, the workspace globals, or the scope inspector.
  const [view, setView] = useState<'env' | 'globals' | 'scope'>('env');
  const [envToDelete, setEnvToDelete] = useState<string | null>(null);
  // Its question belongs to what is shown: it goes with the view and with the dialog.
  const variableExport = useVariableFileExport(open ? `${view}:${selectedEnvId}` : '');
  const selectEnv = (id: string) => {
    setSelectedEnvId(id);
    setView('env');
    setEnvToDelete(null);
  };
  useShownEnvironment(selectEnv);

  // Keep selection in sync when envs change underneath (e.g. delete of selected).
  useEffect(() => {
    if (selectedEnvId && !environments.find((e) => e.id === selectedEnvId)) {
      setSelectedEnvId(environments[0]?.id ?? null);
    } else if (!selectedEnvId && environments.length > 0) {
      setSelectedEnvId(environments[0]?.id ?? null);
    }
  }, [environments, selectedEnvId]);

  const selectedEnv = environments.find((env) => env.id === selectedEnvId) ?? undefined;
  const filteredEnvs = useMemo(() => {
    if (!searchQuery.trim()) return environments;
    const q = searchQuery.trim().toLowerCase();
    const matches = new Set(
      environments.filter((e) => e.name.toLowerCase().includes(q)).map((e) => e.id)
    );
    // Keep a matching sub-environment's base in the list so the child renders
    // under it instead of vanishing from the tree.
    for (const environment of environments) {
      if (matches.has(environment.id) && environment.parentId) matches.add(environment.parentId);
    }
    return environments.filter((e) => matches.has(e.id));
  }, [environments, searchQuery]);
  const orderedEnvs = useMemo(() => {
    const byParent = new Map<string, Environment[]>();
    for (const environment of filteredEnvs) {
      if (!environment.parentId) continue;
      const children = byParent.get(environment.parentId) ?? [];
      children.push(environment);
      byParent.set(environment.parentId, children);
    }
    const ordered = filteredEnvs.flatMap((environment) =>
      environment.parentId ? [] : [environment, ...(byParent.get(environment.id) ?? [])]
    );
    // Sub-environments whose base is not listed (dangling parentId) still show.
    const placed = new Set(ordered.map((environment) => environment.id));
    return [...ordered, ...filteredEnvs.filter((environment) => !placed.has(environment.id))];
  }, [filteredEnvs]);

  // A blank environment (placeholder name) opens straight into renaming.
  const [renameOnOpenId, setRenameOnOpenId] = useState<string | null>(null);
  const createEnv = (name: string, blank = false) => {
    setView('env');
    const env = createNewEnvironment(name);
    addEnvironment(env);
    setSelectedEnvId(env.id);
    if (!blank) return;
    setRenameOnOpenId(env.id);
    // The very first blank environment is the one they mean to use: activate it
    // so its {{vars}} resolve without a second step.
    if (environments.length === 0 && !activeEnvironmentId) setActiveEnvironment(env.id);
  };

  const createSubEnvironment = () => {
    if (!selectedEnv) return;
    const base = selectedEnv.parentId
      ? (environments.find((environment) => environment.id === selectedEnv.parentId) ?? selectedEnv)
      : selectedEnv;
    const env = createNewEnvironment(`${base.name} sub-environment`, {
      parentId: base.id,
      ...(base.collectionId ? { collectionId: base.collectionId } : {}),
    });
    addEnvironment(env);
    selectEnv(env.id);
  };

  const duplicateEnv = (source: Environment) => {
    const clone = duplicateEnvironment(source, uuidv4);
    addEnvironment(clone);
    setSelectedEnvId(clone.id);
  };

  const handleDeleteEnvironment = (id: string) => {
    const refusal = subEnvironmentDeleteRefusal(environments, id);
    if (refusal) return void toast.error(refusal);
    // The question shows above the variables that would go.
    selectEnv(id);
    setEnvToDelete(id);
  };

  const confirmDeleteEnvironment = () => {
    if (envToDelete && !removeEnvironment(envToDelete)) {
      toast.error('Remove its sub-environments first.');
    }
  };

  const handleAddVariable = () => {
    if (!selectedEnvId) return;
    const v: KeyValue = { id: uuidv4(), key: '', value: '', enabled: true };
    addVariable(selectedEnvId, v);
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          className={cn(
            'fixed inset-0 z-50 bg-scrim',
            'data-[state=open]:animate-in data-[state=closed]:animate-out',
            'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0'
          )}
        />
        <ReturnFocusDialogContent
          aria-describedby={undefined}
          className={cn(
            'fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2',
            'w-[920px] max-w-[calc(100vw-32px)] h-[640px] max-h-[calc(100dvh-32px)]',
            'flex flex-col rounded-sp-window sp-overlay overflow-hidden outline-none',
            'data-[state=open]:animate-in data-[state=closed]:animate-out',
            'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0'
          )}
        >
          <div className="flex h-14 items-center justify-between gap-4 px-6 border-b border-sp-line shrink-0">
            <DialogPrimitive.Title className="text-sp-16 font-semibold text-sp-text">
              Environments
            </DialogPrimitive.Title>
            <DialogPrimitive.Close
              aria-label="Close environments"
              className={cn(
                'inline-flex items-center justify-center size-7 rounded-sp-btn shrink-0',
                'text-sp-muted hover:text-sp-text hover:bg-sp-hover',
                'focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent',
                'transition-colors'
              )}
            >
              <X size={14} />
            </DialogPrimitive.Close>
          </div>

          {/* Body */}
          <div className="flex flex-1 min-h-0 max-sm:flex-col">
            {environments.length === 0 && view === 'env' ? (
              <EmptyState onCreate={createEnv} onOpenView={setView} />
            ) : (
              <>
                {/* Left rail */}
                <nav
                  aria-label="Environments"
                  className="w-[244px] shrink-0 border-r border-sp-line flex flex-col max-sm:max-h-[45%] max-sm:w-full max-sm:border-r-0 max-sm:border-b"
                >
                  {(environments.length >= 4 || searchQuery !== '') && (
                    <div className="px-3 pt-3 pb-2">
                      <input
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search environments…"
                        aria-label="Search environments"
                        className={cn(
                          'w-full h-7 px-2 rounded-sp-btn',
                          'bg-sp-field border border-sp-line text-sp-text text-sp-12',
                          'placeholder:text-sp-dim',
                          'focus:outline-none focus:ring-2 focus:ring-sp-accent'
                        )}
                      />
                    </div>
                  )}
                  <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
                    <RailPin
                      label="Globals"
                      selected={view === 'globals'}
                      onSelect={() => setView('globals')}
                    />
                    <RailPin
                      label="Variables in scope"
                      selected={view === 'scope'}
                      onSelect={() => setView('scope')}
                    />
                    <div aria-hidden="true" className="mx-2 my-1 border-t border-sp-line" />
                    {environments.length > 0 && filteredEnvs.length === 0 ? (
                      <div className="py-6 text-center text-sp-12 text-sp-muted">No matches</div>
                    ) : (
                      orderedEnvs.map((env) => (
                        <EnvRow
                          key={env.id}
                          env={env}
                          isSubEnvironment={Boolean(env.parentId)}
                          isSelected={view === 'env' && selectedEnvId === env.id}
                          isActive={activeEnvironmentId === env.id}
                          onSelect={() => selectEnv(env.id)}
                          onDelete={() => handleDeleteEnvironment(env.id)}
                        />
                      ))
                    )}
                  </div>
                  <div className="flex flex-col gap-1 p-2 border-t border-sp-line max-sm:flex-row">
                    <Button
                      variant="outline"
                      className="w-full"
                      onClick={() => createEnv(`Environment ${environments.length + 1}`, true)}
                    >
                      New environment
                    </Button>
                    {selectedEnv && !selectedEnv.parentId && (
                      <Button variant="ghost" className="w-full" onClick={createSubEnvironment}>
                        New sub-environment
                      </Button>
                    )}
                  </div>
                </nav>

                {/* Detail pane */}
                <div className="flex-1 flex flex-col min-w-0 min-h-0">
                  {view === 'globals' ? (
                    <GlobalsPanel />
                  ) : view === 'scope' ? (
                    <ScopeInspector />
                  ) : selectedEnv ? (
                    <>
                      <EnvDetailHeader
                        env={selectedEnv}
                        isActive={activeEnvironmentId === selectedEnv.id}
                        startRenaming={renameOnOpenId === selectedEnv.id}
                        onRenameStarted={() => setRenameOnOpenId(null)}
                        onSetActive={() => setActiveEnvironment(selectedEnv.id)}
                        onRename={(name) => updateEnvironment(selectedEnv.id, { name })}
                        onDuplicate={() => duplicateEnv(selectedEnv)}
                        onExport={() => variableExport.exportEnvironment(selectedEnv, environments)}
                        onDelete={() => handleDeleteEnvironment(selectedEnv.id)}
                      />
                      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
                        <InlineConfirm
                          open={envToDelete === selectedEnv.id}
                          onOpenChange={(open) => !open && setEnvToDelete(null)}
                          title={`Delete "${selectedEnv.name}"?`}
                          description="All variables in this environment are deleted. This cannot be undone."
                          confirmText="Delete environment"
                          onConfirm={confirmDeleteEnvironment}
                          variant="destructive"
                        />
                        {variableExport.secretsStep}
                        <section>
                          <div className="mb-2 flex min-h-5 items-center gap-1">
                            <h2 className="text-sp-13 font-semibold text-sp-text">Variables</h2>
                            <HelpTip label="Variables">
                              Write <code className="font-mono">{'{{name}}'}</code> anywhere in a
                              request. A folder variable wins over a collection variable, then the
                              active environment, then globals.{' '}
                              <code className="font-mono">{'{{$timestamp}}'}</code>,{' '}
                              <code className="font-mono">{'{{$guid}}'}</code> and{' '}
                              <code className="font-mono">{'{{$randomInt}}'}</code> are filled in
                              when you send.
                            </HelpTip>
                          </div>
                          <KeyValueEditor
                            items={selectedEnv.variables}
                            onAdd={handleAddVariable}
                            onUpdate={(varId, updates) =>
                              updateVariable(selectedEnv.id, varId, updates)
                            }
                            onDelete={(varId) => removeVariable(selectedEnv.id, varId)}
                            keyPlaceholder="Variable name"
                            valuePlaceholder="Variable value"
                            addButtonText="Add variable"
                            itemType="variable"
                            enableSecrets
                          />
                        </section>
                        {selectedEnv.variables.some((v) => v.secret) && (
                          <p className="text-sp-12 text-sp-muted">
                            Secret values are masked on screen and in collection exports, but they
                            are stored as plain text and scripts can read them. To keep a credential
                            in the system keychain, enter it in a request&rsquo;s Auth tab instead.
                          </p>
                        )}
                      </div>
                    </>
                  ) : (
                    <p className="m-auto text-sp-13 text-sp-muted">Select an environment</p>
                  )}
                </div>
              </>
            )}
          </div>
        </ReturnFocusDialogContent>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export default withErrorBoundary(EnvironmentManager);
