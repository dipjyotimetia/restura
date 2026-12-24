/** The Open Workflow Specification files that live next to a folder collection. */
import { v4 as uuidv4 } from 'uuid';
import type { ElectronAPI } from '../../../electron/types/electron-api';
import { useWorkflowStore } from '../useWorkflowStore';

/** Collections whose workflows are being replaced from disk: not a local edit. */
export const workflowReloadCollections = new Set<string>();

function getElectronOwsWorkspace(): ElectronAPI['owsWorkspace'] | null {
  if (typeof window !== 'undefined' && window.electron?.owsWorkspace) {
    return window.electron.owsWorkspace;
  }
  return null;
}

export async function loadOwsWorkspaceForCollection(
  directoryPath: string,
  collectionId: string
): Promise<void> {
  const workspace = getElectronOwsWorkspace();
  if (!workspace) return;
  const listed = await workspace.list(directoryPath);
  if (!listed.ok) throw new Error(listed.error);
  const loaded = await Promise.all(
    listed.workflowIds.map(async (workspaceId) => {
      const result = await workspace.load(directoryPath, workspaceId);
      if (!result.ok) throw new Error(result.error);
      return { workspaceId, artifact: result.artifact };
    })
  );

  workflowReloadCollections.add(collectionId);
  try {
    const workflowStore = useWorkflowStore.getState();
    const existing = new Map(
      workflowStore.workflows
        .filter((workflow) => workflow.collectionId === collectionId)
        .map((workflow) => [workflow.workspaceId ?? workflow.id, workflow])
    );
    workflowStore.removeWorkflowsByCollectionId(collectionId);
    const now = Date.now();
    for (const { workspaceId, artifact } of loaded) {
      const previous = existing.get(workspaceId);
      workflowStore.addWorkflow({
        id: previous?.id ?? uuidv4(),
        collectionId,
        workspaceId,
        document: artifact.workflow,
        bindings: artifact.bindings,
        layout: artifact.layout,
        createdAt: previous?.createdAt ?? now,
        updatedAt: now,
      });
    }
  } finally {
    workflowReloadCollections.delete(collectionId);
  }
}

export async function saveOwsWorkspaceForCollection(
  directoryPath: string,
  collectionId: string
): Promise<void> {
  const workspace = getElectronOwsWorkspace();
  if (!workspace) return;
  const workflowStore = useWorkflowStore.getState();
  const workflows = workflowStore.workflows.filter(
    (workflow) => workflow.collectionId === collectionId
  );
  const desired = new Set<string>();
  for (const workflow of workflows) {
    const workspaceId = workflow.workspaceId ?? workflow.id;
    desired.add(workspaceId);
    const result = await workspace.save(directoryPath, workspaceId, {
      workflow: workflow.document,
      bindings: workflow.bindings,
      layout: workflow.layout,
    });
    if (!result.ok) throw new Error(result.error);
  }
  const listed = await workspace.list(directoryPath);
  if (!listed.ok) throw new Error(listed.error);
  for (const workspaceId of listed.workflowIds) {
    if (desired.has(workspaceId)) continue;
    const result = await workspace.delete(directoryPath, workspaceId);
    if (!result.ok) throw new Error(result.error);
  }
}

/** Whether two states of the workflow store differ for this collection. */
export function workflowArtifactsChanged(
  current: ReturnType<typeof useWorkflowStore.getState>['workflows'],
  previous: ReturnType<typeof useWorkflowStore.getState>['workflows'],
  collectionId: string
): boolean {
  const currentForCollection = current.filter((workflow) => workflow.collectionId === collectionId);
  const previousForCollection = previous.filter(
    (workflow) => workflow.collectionId === collectionId
  );
  return (
    currentForCollection.length !== previousForCollection.length ||
    currentForCollection.some((workflow, index) => {
      const before = previousForCollection[index];
      return (
        !before ||
        before.id !== workflow.id ||
        before.workspaceId !== workflow.workspaceId ||
        before.updatedAt !== workflow.updatedAt
      );
    })
  );
}
