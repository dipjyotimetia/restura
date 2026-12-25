/**
 * Validation for Restura's Arazzo profile. Each problem becomes an issue with
 * a stable `code` and a JSON-Pointer-style `path`; nothing is removed from the
 * document. An `error` scoped to a workflow makes that workflow (and any
 * workflow that calls or depends on it) not runnable; other workflows stay
 * runnable. `warning`s never block a run.
 */

import { isRecord } from '../object-keys';
import type { ArazzoDocument, ArazzoStep, ArazzoWorkflow } from './document';
import { ARAZZO_SUPPORTED_VERSION } from './document';
import { expressionTypeName, referencedStepIds } from './expression';
import { resolveInputsSchema } from './references';
import { roundedInteger } from './rounded-numbers';
import { type ArazzoSources, resolveStepTarget, unsupportedSourceReason } from './sources';
import {
  checkDeclaredParameters,
  checkSelectorValues,
  validateActions,
  validateCriteria,
  validateOutputs,
  validateParameters,
} from './validate-objects';

export interface ArazzoIssue {
  path: string;
  message: string;
  severity: 'error' | 'warning';
  code: string;
  workflowId?: string;
}

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;

export function validateArazzoDocument(
  document: ArazzoDocument,
  sources?: ArazzoSources
): ArazzoIssue[] {
  const issues: ArazzoIssue[] = [];
  const add = (
    severity: ArazzoIssue['severity'],
    code: string,
    path: string,
    message: string,
    workflowId?: string
  ) => issues.push({ severity, code, path, message, ...(workflowId ? { workflowId } : {}) });

  if (typeof document.arazzo !== 'string' || !ARAZZO_SUPPORTED_VERSION.test(document.arazzo)) {
    add(
      'error',
      'unsupported-version',
      '/arazzo',
      `Arazzo version '${String(document.arazzo)}' is not supported (1.0.x, 1.1.x).`
    );
  }
  if (!isRecord(document.info) || typeof document.info.title !== 'string') {
    add('error', 'invalid-info', '/info', 'info.title is required.');
  }

  const rounded = roundedInteger(document);
  if (rounded !== undefined) {
    add(
      'warning',
      'rounded-number',
      rounded,
      'This number is too large to keep every digit and was rounded. Write it as text; for a JSON payload, write the whole payload as text.'
    );
  }

  const sourceTypes = new Map<string, string | undefined>();
  if (!Array.isArray(document.sourceDescriptions) || document.sourceDescriptions.length === 0) {
    add(
      'error',
      'missing-sources',
      '/sourceDescriptions',
      'At least one source description is required.'
    );
  } else {
    document.sourceDescriptions.forEach((source, index) => {
      const path = `/sourceDescriptions/${index}`;
      if (!isRecord(source) || typeof source.name !== 'string' || typeof source.url !== 'string') {
        add('error', 'invalid-source', path, 'A source description needs a name and a url.');
        return;
      }
      if (sourceTypes.has(source.name)) {
        add(
          'error',
          'duplicate-source',
          `${path}/name`,
          `Source name '${source.name}' is used twice.`
        );
      }
      sourceTypes.set(source.name, source.type);
      if (source.type === 'arazzo') {
        add(
          'warning',
          'unsupported-source-type',
          `${path}/type`,
          'Arazzo-type source descriptions (workflows in other documents) are not supported; steps that use them cannot run.'
        );
      } else if (
        source.type !== undefined &&
        source.type !== 'openapi' &&
        source.type !== 'asyncapi'
      ) {
        add(
          'warning',
          'unsupported-source-type',
          `${path}/type`,
          `Source type '${String(source.type)}' is not supported.`
        );
      }
      const loaded = sources?.[source.name];
      if (loaded) {
        const reason = unsupportedSourceReason(source.type, loaded.document);
        if (reason) add('warning', 'unsupported-source', path, `${source.name}: ${reason}`);
      }
    });
  }

  if (!Array.isArray(document.workflows) || document.workflows.length === 0) {
    add('error', 'missing-workflows', '/workflows', 'At least one workflow is required.');
    return issues;
  }
  const workflowIds = new Set<string>();
  document.workflows.forEach((workflow, index) => {
    if (!isRecord(workflow) || typeof workflow.workflowId !== 'string') {
      add('error', 'invalid-workflow', `/workflows/${index}`, 'A workflow needs a workflowId.');
      return;
    }
    if (workflowIds.has(workflow.workflowId)) {
      add(
        'error',
        'duplicate-workflow',
        `/workflows/${index}/workflowId`,
        `workflowId '${workflow.workflowId}' is used twice.`,
        workflow.workflowId
      );
    }
    workflowIds.add(workflow.workflowId);
  });

  document.workflows.forEach((workflow, index) => {
    if (!isRecord(workflow) || typeof workflow.workflowId !== 'string') return;
    validateWorkflow(
      document,
      workflow,
      `/workflows/${index}`,
      workflowIds,
      sourceTypes,
      sources,
      add
    );
  });
  detectDependencyCycles(document, add);
  return issues;
}

type Add = (
  severity: ArazzoIssue['severity'],
  code: string,
  path: string,
  message: string,
  workflowId?: string
) => void;

function validateWorkflow(
  document: ArazzoDocument,
  workflow: ArazzoWorkflow,
  path: string,
  workflowIds: Set<string>,
  sourceTypes: Map<string, string | undefined>,
  sources: ArazzoSources | undefined,
  add: Add
): void {
  const id = workflow.workflowId;
  const err = (code: string, at: string, message: string) => add('error', code, at, message, id);
  const warn = (code: string, at: string, message: string) => add('warning', code, at, message, id);

  if (!ID_PATTERN.test(id))
    warn(
      'workflow-id-format',
      `${path}/workflowId`,
      `workflowId '${id}' should match [A-Za-z0-9_-]+.`
    );
  if (workflow.inputs !== undefined) {
    const { missing, external } = resolveInputsSchema(document, workflow.inputs);
    for (const ref of missing)
      err(
        'unresolved-input-ref',
        `${path}/inputs`,
        `Input schema reference '${ref}' does not resolve.`
      );
    for (const ref of external)
      warn(
        'external-input-ref',
        `${path}/inputs`,
        `Input schema reference '${ref}' is not local and is not checked.`
      );
  }
  for (const [index, dependency] of dependencyList(workflow.dependsOn, `${path}/dependsOn`, err)) {
    if (dependency.startsWith('$sourceDescriptions.')) {
      err(
        'unsupported-external-workflow',
        `${path}/dependsOn/${index}`,
        'Depending on a workflow in another Arazzo document is not supported.'
      );
    } else if (!workflowIds.has(dependency)) {
      err(
        'unknown-workflow',
        `${path}/dependsOn/${index}`,
        `Workflow '${dependency}' does not exist.`
      );
    }
  }

  const steps = Array.isArray(workflow.steps) ? workflow.steps : [];
  if (steps.length === 0)
    err('missing-steps', `${path}/steps`, 'A workflow needs at least one step.');
  const stepIds = new Set<string>();
  const stepIndex = new Map<string, number>();
  steps.forEach((step, index) => {
    if (!isRecord(step) || typeof step.stepId !== 'string') return;
    if (stepIds.has(step.stepId))
      err(
        'duplicate-step',
        `${path}/steps/${index}/stepId`,
        `stepId '${step.stepId}' is used twice.`
      );
    stepIds.add(step.stepId);
    stepIndex.set(step.stepId, index);
  });
  const usesDependsOn = steps.some((step) => isRecord(step) && Array.isArray(step.dependsOn));

  validateParameters(document, workflow.parameters, `${path}/parameters`, err, warn);
  validateActions(
    document,
    workflow.successActions,
    `${path}/successActions`,
    'successActions',
    stepIds,
    err,
    warn
  );
  validateActions(
    document,
    workflow.failureActions,
    `${path}/failureActions`,
    'failureActions',
    stepIds,
    err,
    warn
  );
  validateOutputs(workflow.outputs, `${path}/outputs`, err, warn);

  steps.forEach((step, index) => {
    const at = `${path}/steps/${index}`;
    if (!isRecord(step) || typeof step.stepId !== 'string') {
      err('invalid-step', at, 'A step needs a stepId.');
      return;
    }
    validateStep(
      document,
      workflow,
      step,
      at,
      workflowIds,
      sourceTypes,
      sources,
      stepIds,
      err,
      warn
    );
    for (const referenced of referencedStepIds({ ...step, stepId: undefined })) {
      const target = stepIndex.get(referenced);
      if (target === undefined) {
        err(
          'unknown-step',
          at,
          `Step '${referenced}' referenced by $steps does not exist in this workflow.`
        );
      } else if (target > index && !usesDependsOn) {
        warn(
          'forward-step-reference',
          at,
          `Step '${step.stepId}' reads outputs of the later step '${referenced}'.`
        );
      }
    }
  });
  for (const referenced of referencedStepIds(workflow.outputs)) {
    if (!stepIds.has(referenced))
      err(
        'unknown-step',
        `${path}/outputs`,
        `Step '${referenced}' referenced by $steps does not exist in this workflow.`
      );
  }
}

function validateStep(
  document: ArazzoDocument,
  workflow: ArazzoWorkflow,
  step: ArazzoStep,
  path: string,
  workflowIds: Set<string>,
  sourceTypes: Map<string, string | undefined>,
  sources: ArazzoSources | undefined,
  stepIds: Set<string>,
  err: (code: string, at: string, message: string) => void,
  warn: (code: string, at: string, message: string) => void
): void {
  if (!ID_PATTERN.test(step.stepId))
    warn(
      'step-id-format',
      `${path}/stepId`,
      `stepId '${step.stepId}' should match [A-Za-z0-9_-]+.`
    );
  const targets = ['operationId', 'operationPath', 'channelPath', 'workflowId'].filter(
    (key) => typeof step[key] === 'string'
  );
  if (targets.length !== 1) {
    err(
      'invalid-step-target',
      path,
      'A step needs exactly one of operationId, operationPath, channelPath or workflowId.'
    );
  }
  const referencedSource =
    /^\$sourceDescriptions\.([A-Za-z0-9_-]+)\./.exec(
      String(step.operationId ?? step.workflowId ?? '')
    )?.[1] ??
    /^\{\$sourceDescriptions\.([A-Za-z0-9_-]+)\./.exec(
      String(step.operationPath ?? step.channelPath ?? '')
    )?.[1];
  if (referencedSource && !sourceTypes.has(referencedSource)) {
    err('unknown-source', path, `Source description '${referencedSource}' does not exist.`);
  } else if (referencedSource && sourceTypes.get(referencedSource) === 'arazzo') {
    err(
      'unsupported-external-workflow',
      path,
      'Steps that call workflows in another Arazzo document are not supported.'
    );
  }
  if (
    typeof step.workflowId === 'string' &&
    !step.workflowId.startsWith('$') &&
    !workflowIds.has(step.workflowId)
  ) {
    err('unknown-workflow', `${path}/workflowId`, `Workflow '${step.workflowId}' does not exist.`);
  }
  if (step.action !== undefined && step.action !== 'send' && step.action !== 'receive') {
    err('invalid-action', `${path}/action`, "action must be 'send' or 'receive'.");
  }
  if (step.correlationId !== undefined && step.action === 'send') {
    warn(
      'correlation-on-send',
      `${path}/correlationId`,
      'correlationId only applies to receive steps.'
    );
  }
  if (step.timeout !== undefined && (!Number.isInteger(step.timeout) || step.timeout <= 0)) {
    err(
      'invalid-timeout',
      `${path}/timeout`,
      'timeout must be a positive integer number of milliseconds.'
    );
  }
  for (const [index, dependency] of dependencyList(step.dependsOn, `${path}/dependsOn`, err)) {
    if (dependency.startsWith('$')) {
      err(
        'unsupported-cross-workflow-dependency',
        `${path}/dependsOn/${index}`,
        'Step dependencies on other workflows or documents are not supported.'
      );
    } else if (!stepIds.has(dependency)) {
      err(
        'unknown-step',
        `${path}/dependsOn/${index}`,
        `Step '${dependency}' does not exist in this workflow.`
      );
    }
  }
  validateParameters(
    document,
    step.parameters,
    `${path}/parameters`,
    err,
    warn,
    typeof step.workflowId === 'string'
  );
  const body = step.requestBody;
  if (body !== undefined) {
    if (!isRecord(body)) {
      err('invalid-request-body', `${path}/requestBody`, 'requestBody must be an object.');
    } else {
      const contentType =
        typeof body.contentType === 'string' ? body.contentType.toLowerCase() : '';
      if (contentType.startsWith('multipart/')) {
        err(
          'unsupported-multipart',
          `${path}/requestBody/contentType`,
          'multipart request bodies are not supported.'
        );
      }
      for (const [index, replacement] of (Array.isArray(body.replacements)
        ? body.replacements
        : []
      ).entries()) {
        const selectorType = expressionTypeName(replacement?.targetSelectorType);
        const xml = contentType.includes('xml');
        if (selectorType === 'xpath' || selectorType === 'jsonpath' || (!selectorType && xml)) {
          err(
            'unsupported-replacement-target',
            `${path}/requestBody/replacements/${index}`,
            'Only JSON Pointer replacement targets are supported.'
          );
        }
        checkSelectorValues(
          replacement?.value,
          `${path}/requestBody/replacements/${index}/value`,
          err,
          warn
        );
      }
      checkSelectorValues(body.payload, `${path}/requestBody/payload`, err, warn);
    }
  }
  validateCriteria(step.successCriteria, `${path}/successCriteria`, err, warn);
  validateActions(
    document,
    step.onSuccess,
    `${path}/onSuccess`,
    'successActions',
    stepIds,
    err,
    warn
  );
  validateActions(
    document,
    step.onFailure,
    `${path}/onFailure`,
    'failureActions',
    stepIds,
    err,
    warn
  );
  validateOutputs(step.outputs, `${path}/outputs`, err, warn);

  if (
    sources &&
    targets.length === 1 &&
    typeof step.workflowId !== 'string' &&
    !(referencedSource && sourceTypes.get(referencedSource) === 'arazzo')
  ) {
    const resolved = resolveStepTarget(step, document, sources);
    if (!resolved.ok) {
      err('unresolved-operation', path, resolved.message);
    } else if (resolved.target.kind === 'message') {
      if (resolved.target.requiresAuth) {
        warn(
          'broker-login-required',
          path,
          'The AsyncAPI server declares security: give it a broker login or a client certificate (desktop: Broker logins; CLI: --broker-auth, --broker-tls), or the broker may refuse the connection.'
        );
      }
      if (step.correlationId !== undefined && !resolved.target.correlationLocation) {
        err(
          'missing-correlation-location',
          path,
          'The AsyncAPI message declares no correlationId location, so messages cannot be correlated.'
        );
      }
    } else {
      if (step.action !== undefined)
        warn('action-on-http', `${path}/action`, 'action only applies to AsyncAPI steps.');
      checkDeclaredParameters(document, workflow, step, resolved.target, path, err, warn);
    }
  }
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

/** The string entries of a `dependsOn` list, with an error for any other shape. */
function dependencyList(
  value: unknown,
  path: string,
  err: (code: string, path: string, message: string) => void
): [number, string][] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    err('invalid-depends-on', path, 'dependsOn must be a list of ids.');
    return [];
  }
  const out: [number, string][] = [];
  value.forEach((item, index) => {
    if (typeof item === 'string') out.push([index, item]);
    else err('invalid-depends-on', `${path}/${index}`, 'dependsOn entries must be strings.');
  });
  return out;
}

function detectDependencyCycles(document: ArazzoDocument, add: Add): void {
  const edges = new Map<string, string[]>();
  for (const workflow of document.workflows) {
    if (!isRecord(workflow) || typeof workflow.workflowId !== 'string') continue;
    const next = stringsOf(workflow.dependsOn);
    for (const step of Array.isArray(workflow.steps) ? workflow.steps : []) {
      if (isRecord(step) && typeof step.workflowId === 'string') next.push(step.workflowId);
    }
    edges.set(workflow.workflowId, next);
  }
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (id: string, trail: string[]): void => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'visiting') {
      add(
        'error',
        'workflow-cycle',
        '/workflows',
        `Workflows call or depend on each other in a cycle: ${[...trail, id].join(' -> ')}.`,
        id
      );
      return;
    }
    state.set(id, 'visiting');
    for (const next of edges.get(id) ?? []) if (edges.has(next)) visit(next, [...trail, id]);
    state.set(id, 'done');
  };
  for (const id of edges.keys()) visit(id, []);
}

/** Workflow ids reachable from `workflowId` through step calls and dependsOn. */
export function workflowClosure(document: ArazzoDocument, workflowId: string): Set<string> {
  const seen = new Set<string>();
  const queue = [workflowId];
  while (queue.length > 0) {
    const id = queue.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    const workflow = document.workflows.find((candidate) => candidate.workflowId === id);
    if (!workflow) continue;
    queue.push(...stringsOf(workflow.dependsOn));
    for (const step of workflow.steps ?? [])
      if (typeof step.workflowId === 'string') queue.push(step.workflowId);
  }
  return seen;
}

/** Errors that block running `workflowId`: its own, its callees', and document-level ones. */
export function blockingIssues(
  document: ArazzoDocument,
  issues: readonly ArazzoIssue[],
  workflowId: string
): ArazzoIssue[] {
  const closure = workflowClosure(document, workflowId);
  return issues.filter(
    (issue) =>
      issue.severity === 'error' &&
      (issue.workflowId === undefined || closure.has(issue.workflowId))
  );
}
