import {
  hasUnsupportedPostmanAuth,
  unreadSettingsFile,
} from '@shared/collections/postman/auth-guard';
import { SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { v4 as uuidv4 } from 'uuid';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import KeyValueEditor from '@/components/shared/KeyValueEditor';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Segmented } from '@/components/ui/spatial';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { AuthTab } from '@/features/auth/components/AuthTab';
import { isNoAuth } from '@/features/auth/lib/authInheritance';
import { type UnsetAuthChoice, withUnsetAuth } from '@/features/auth/lib/unsetAuthChoice';
import { loadContractSpec } from '@/features/contracts/lib/specLoader';
import ScriptPermissionsFields from '@/features/scripts/components/ScriptPermissionsFields';
import ScriptsEditor from '@/features/scripts/components/ScriptsEditor';
import {
  readCollectionScriptPermissions,
  writeCollectionScriptPermissions,
} from '@/features/scripts/lib/scriptPermissionsStore';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import { useCollectionStore } from '@/store/useCollectionStore';
import type {
  AuthConfig,
  Collection,
  CollectionItem,
  CollectionScriptPermissions,
  ContractSpecSource,
  ScopedVariable,
} from '@/types';

// react-markdown only loads when docs are previewed.
const MarkdownPreview = lazyComponent(() => import('@/components/shared/MarkdownPreview'));

/**
 * Settings dialog for a collection or a folder. Until this existed, the
 * data-model fields the runner already consumes — collection variables,
 * collection/folder-level scripts, description, contract spec, folder auth —
 * were import-only: a Postman import populated them but nothing in the UI
 * could view or edit them.
 *
 * Scope differences:
 *  - collection → Auth · Variables · Scripts · Docs · Contract
 *  - folder     → Auth · Scripts (contracts are collection-scoped)
 */

export type SettingsTarget =
  | { scope: 'collection'; collection: Collection }
  | { scope: 'folder'; collectionId: string; item: CollectionItem };

interface Props {
  target: SettingsTarget | null;
  onClose: () => void;
}

type ContractSource = 'none' | ContractSpecSource['source'];

/** Both switches as booleans, so the dirty check ignores absent vs `false`. */
function permissionsDraft(p: CollectionScriptPermissions): {
  vault: boolean;
  fullCookieJar: boolean;
} {
  return { vault: p.vault === true, fullCookieJar: p.fullCookieJar === true };
}

interface SettingsDrafts {
  auth: AuthConfig;
  variables: ScopedVariable[];
  preRequestScript: string;
  testScript: string;
  scriptPermissions: CollectionScriptPermissions;
  description: string;
  contractSource: ContractSource;
  contractUrl: string;
  contractInline: string;
}

/** The drafts as stored on the target; the dialog is dirty when the current ones differ. */
function draftsFrom(target: SettingsTarget): SettingsDrafts {
  const source = target.scope === 'collection' ? target.collection : target.item;
  return {
    auth: isNoAuth(source) ? { type: 'none', inherit: false } : (source.auth ?? { type: 'none' }),
    variables: source.variables ?? [],
    preRequestScript: source.preRequestScript ?? '',
    testScript: source.testScript ?? '',
    scriptPermissions: permissionsDraft(
      target.scope === 'collection' ? readCollectionScriptPermissions(target.collection.id) : {}
    ),
    description: target.scope === 'collection' ? (target.collection.description ?? '') : '',
    contractSource: source.contractSpec?.source ?? 'none',
    contractUrl: source.contractSpec?.url ?? '',
    contractInline: source.contractSpec?.inline ?? '',
  };
}

export function CollectionSettingsDialog({ target, onClose }: Props) {
  if (!target) return null;
  // Keyed by target, so another collection or folder starts from its own drafts.
  const targetId = target.scope === 'collection' ? target.collection.id : target.item.id;
  return <TargetSettingsDialog key={targetId} target={target} onClose={onClose} />;
}

function TargetSettingsDialog({ target, onClose }: Props & { target: SettingsTarget }) {
  const updateCollection = useCollectionStore((s) => s.updateCollection);
  const updateCollectionItem = useCollectionStore((s) => s.updateCollectionItem);

  const [seeded] = useState(() => draftsFrom(target));
  const [auth, setAuth] = useState(seeded.auth);
  const [variables, setVariables] = useState(seeded.variables);
  const [docsPreview, setDocsPreview] = useState(false);
  const [preRequestScript, setPreRequestScript] = useState(seeded.preRequestScript);
  const [testScript, setTestScript] = useState(seeded.testScript);
  // Kept in local settings, not on the collection (see scriptPermissions.ts).
  const [scriptPermissions, setScriptPermissions] = useState(seeded.scriptPermissions);
  const [description, setDescription] = useState(seeded.description);
  const [contractSource, setContractSource] = useState(seeded.contractSource);
  const [contractUrl, setContractUrl] = useState(seeded.contractUrl);
  const [contractInline, setContractInline] = useState(seeded.contractInline);
  const [saving, setSaving] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);

  const dirty =
    JSON.stringify(seeded) !==
    JSON.stringify({
      auth,
      variables,
      preRequestScript,
      testScript,
      scriptPermissions: permissionsDraft(scriptPermissions),
      description,
      contractSource,
      contractUrl,
      contractInline,
    } satisfies SettingsDrafts);

  const requestClose = () => {
    if (dirty) {
      setDiscardOpen(true);
      return;
    }
    onClose();
  };

  const name = target.scope === 'collection' ? target.collection.name : target.item.name;

  const buildContractSpec = (): ContractSpecSource | undefined => {
    if (contractSource === 'url' && contractUrl.trim()) {
      return { kind: 'openapi', source: 'url', url: contractUrl.trim() };
    }
    if (contractSource === 'inline' && contractInline.trim()) {
      return { kind: 'openapi', source: 'inline', inline: contractInline };
    }
    return undefined;
  };

  const handleSave = async () => {
    const scopeLabel = target.scope === 'collection' ? 'Collection' : 'Folder';
    const normalizedKeys = variables.map((variable) => variable.key.trim());
    if (normalizedKeys.some((key) => key.length === 0)) {
      toast.error(`${scopeLabel} variables must have a name`);
      return;
    }
    if (new Set(normalizedKeys).size !== normalizedKeys.length) {
      toast.error(`${scopeLabel} variable names must be unique`);
      return;
    }
    if (target.scope === 'collection') {
      const contractSpec = buildContractSpec();
      if (contractSource !== 'none' && !contractSpec) {
        toast.error('Complete the contract source before saving');
        return;
      }
      if (contractSpec) {
        setSaving(true);
        const validation = await loadContractSpec(contractSpec);
        setSaving(false);
        if (!validation.ok) {
          toast.error('Contract could not be loaded', { description: validation.error });
          return;
        }
      }
    }

    // A plain `none` says nothing, so it is stored as no auth at all.
    const common = {
      auth: auth.type !== 'none' || auth.inherit !== undefined ? auth : undefined,
      preRequestScript: preRequestScript.trim() ? preRequestScript : undefined,
      testScript: testScript.trim() ? testScript : undefined,
      // Saved trimmed, as checked above: `{{name}}` never matches a padded name.
      variables:
        variables.length > 0
          ? variables.map((variable) => ({ ...variable, key: variable.key.trim() }))
          : undefined,
    };
    if (target.scope === 'collection') {
      updateCollection(target.collection.id, {
        ...common,
        contractSpec: buildContractSpec(),
        description: description.trim() ? description : undefined,
      });
      writeCollectionScriptPermissions(target.collection.id, scriptPermissions);
    } else {
      updateCollectionItem(target.collectionId, target.item.id, {
        ...common,
      });
    }
    onClose();
  };

  const isCollection = target.scope === 'collection';
  const source = target.scope === 'collection' ? target.collection : target.item;
  const unsupportedAuth = hasUnsupportedPostmanAuth(source);
  const unreadFile = unreadSettingsFile(source);
  const undecided = unsupportedAuth !== undefined && auth.inherit === undefined;
  const inheritsAuth = !isCollection && auth.inherit !== false;
  // Nothing is above a collection, so its "No Auth" needs no second meaning.
  const unset: UnsetAuthChoice | undefined =
    isCollection && !unsupportedAuth
      ? undefined
      : {
          selected: undecided ? undefined : inheritsAuth ? 'inherit' : 'no-auth',
          ...(isCollection ? {} : { inheritLabel: 'Inherit from parent' }),
          pinInherit: unsupportedAuth !== undefined || isNoAuth(source, { type: 'none' }),
        };
  const legacyFolderContract = target.scope === 'folder' ? target.item.contractSpec : undefined;

  const promoteFolderContract = () => {
    if (target.scope !== 'folder' || !legacyFolderContract) return;
    updateCollection(target.collectionId, { contractSpec: legacyFolderContract });
    updateCollectionItem(target.collectionId, target.item.id, { contractSpec: undefined });
    toast.success('Folder contract promoted to the collection');
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && requestClose()}>
      <DialogContent className="max-w-2xl max-h-[85vh] flex flex-col">
        <DialogHeader icon={SlidersHorizontal}>
          <DialogTitle>
            {isCollection ? 'Collection settings' : 'Folder settings'} — {name}
          </DialogTitle>
          <DialogDescription className="sr-only">
            Configure default auth, variables, scripts, and contract spec
            {isCollection ? ', and documentation' : ''} for {name}.
          </DialogDescription>
        </DialogHeader>

        {legacyFolderContract && (
          <div className="rounded-sp-btn border border-warning/40 bg-warning/10 p-3 text-xs">
            <p className="text-muted-foreground">
              This folder contains a legacy contract attachment. Contracts are now configured at
              collection scope.
            </p>
            <Button className="mt-2" size="sm" variant="outline" onClick={promoteFolderContract}>
              Promote to collection
            </Button>
          </div>
        )}

        <Tabs defaultValue="auth" className="flex-1 min-h-0 flex flex-col">
          <TabsList className="self-start">
            <TabsTrigger value="auth">Auth</TabsTrigger>
            <TabsTrigger value="variables">Variables</TabsTrigger>
            <TabsTrigger value="scripts">Scripts</TabsTrigger>
            {isCollection && <TabsTrigger value="docs">Docs</TabsTrigger>}
            {isCollection && <TabsTrigger value="contract">Contract</TabsTrigger>}
          </TabsList>

          <div className="flex-1 min-h-0 overflow-y-auto py-3">
            <TabsContent value="auth" className="mt-0 space-y-2">
              <p className="text-xs text-muted-foreground">
                {isCollection
                  ? 'Default auth for every request in this collection that has no auth of its own.'
                  : 'Default auth for requests in this folder (overrides the collection default; nearest folder wins).'}
              </p>
              <AuthTab
                request={{
                  id: target.scope === 'collection' ? target.collection.id : target.item.id,
                  auth,
                }}
                onChange={(next) =>
                  // Nothing is above a collection, so "No Auth" needs no mark there.
                  setAuth(
                    isCollection && !unsupportedAuth && next.type === 'none'
                      ? withUnsetAuth(next, 'inherit', false)
                      : next
                  )
                }
                {...(unset && { unset })}
                notices={
                  undecided &&
                  auth.type === 'none' && (
                    <p role="alert" className="text-xs text-warning">
                      {unreadFile
                        ? `${unreadFile} cannot be read, so the auth in it is not known and requests that inherit it are not sent. Fix that file.`
                        : `Restura does not support the imported auth type “${unsupportedAuth}”, so requests that inherit it are not sent. Choose what they should send instead.`}
                    </p>
                  )
                }
                showInheritedHint={false}
              />
            </TabsContent>

            {
              <TabsContent value="variables" className="mt-0 space-y-2">
                <p className="text-xs text-muted-foreground">
                  {isCollection
                    ? 'Collection variables are available as {{name}} in every request of this collection. They override the active environment and globals; folder variables override them.'
                    : 'Folder variables are available as {{name}} in every request inside this folder. They override collection, environment and global values; the nearest folder wins.'}
                  {isCollection && ' Mark a variable local to keep it out of exports.'}
                </p>
                <KeyValueEditor
                  items={variables}
                  onAdd={() =>
                    setVariables((prev) => [
                      ...prev,
                      { id: uuidv4(), key: '', value: '', enabled: true },
                    ])
                  }
                  onUpdate={(id, updates) =>
                    setVariables((prev) =>
                      prev.map((v) => (v.id === id ? { ...v, ...updates } : v))
                    )
                  }
                  onDelete={(id) => setVariables((prev) => prev.filter((v) => v.id !== id))}
                  keyPlaceholder="variable"
                  valuePlaceholder="value"
                  addButtonText="Add variable"
                  itemType="variable"
                  enablePrivate={isCollection}
                />
              </TabsContent>
            }

            <TabsContent value="scripts" className="mt-0 space-y-2">
              <p className="text-xs text-muted-foreground">
                {isCollection
                  ? 'Run for every request in a collection run, before folder- and request-level scripts.'
                  : 'Run for every descendant request in a collection run, after collection-level scripts.'}
              </p>
              <ScriptsEditor
                preRequestScript={preRequestScript}
                testScript={testScript}
                onPreRequestScriptChange={setPreRequestScript}
                onTestScriptChange={setTestScript}
              />
              {isCollection && (
                <ScriptPermissionsFields
                  value={scriptPermissions}
                  onChange={setScriptPermissions}
                />
              )}
            </TabsContent>

            {isCollection && (
              <TabsContent value="docs" className="mt-0 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-muted-foreground">
                    Markdown description — shown in the generated API docs.
                  </p>
                  <Segmented
                    size="sm"
                    value={docsPreview ? 'preview' : 'write'}
                    onChange={(v) => setDocsPreview(v === 'preview')}
                    options={[
                      { value: 'write', label: 'Write' },
                      { value: 'preview', label: 'Preview' },
                    ]}
                    ariaLabel="Docs view"
                  />
                </div>
                {docsPreview ? (
                  <div className="min-h-[200px] rounded-sp-btn border border-sp-line p-3">
                    <MarkdownPreview source={description} />
                  </div>
                ) : (
                  <Textarea
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="What does this API do?"
                    className="min-h-[200px] font-mono text-xs"
                  />
                )}
              </TabsContent>
            )}

            {isCollection && (
              <TabsContent value="contract" className="mt-0 space-y-3">
                <p className="text-xs text-muted-foreground">
                  Attach an OpenAPI spec. Each response is checked against it, with the result on
                  the response&apos;s Contract tab and in collection runs. It is also used to
                  generate mock server routes.
                </p>
                <Label htmlFor="collection-contract-source" className="text-xs">
                  Contract source
                </Label>
                <Select
                  value={contractSource}
                  onValueChange={(v) => setContractSource(v as ContractSource)}
                >
                  <SelectTrigger id="collection-contract-source" className="w-48">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No contract</SelectItem>
                    <SelectItem value="url">From URL</SelectItem>
                    <SelectItem value="inline">Inline (paste)</SelectItem>
                  </SelectContent>
                </Select>
                {contractSource === 'url' && (
                  <Input
                    aria-label="OpenAPI spec URL"
                    value={contractUrl}
                    onChange={(e) => setContractUrl(e.target.value)}
                    placeholder="https://example.com/openapi.yaml"
                    className="font-mono text-xs"
                  />
                )}
                {contractSource === 'inline' && (
                  <Textarea
                    aria-label="Inline OpenAPI spec"
                    value={contractInline}
                    onChange={(e) => setContractInline(e.target.value)}
                    placeholder="Paste OpenAPI YAML or JSON…"
                    className="min-h-[200px] font-mono text-xs"
                  />
                )}
              </TabsContent>
            )}
          </div>
        </Tabs>

        <DialogFooter>
          <Button variant="ghost" onClick={requestClose}>
            Cancel
          </Button>
          <Button onClick={() => void handleSave()} disabled={saving}>
            {saving ? 'Validating…' : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="Discard unsaved settings changes?"
        description={`Your edits to the ${isCollection ? 'collection' : 'folder'} settings will be lost.`}
        confirmText="Discard changes"
        variant="destructive"
        onConfirm={() => {
          setDiscardOpen(false);
          onClose();
        }}
      />
    </Dialog>
  );
}
