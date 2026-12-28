/**
 * Node-only OWS SDK boundary. The upstream SDK uses Ajv's dynamic code
 * generator, which Electron's renderer CSP correctly forbids. Keep full SDK
 * parsing/normalization/validation in Node workspace and
 * CLI paths; the renderer uses the safe profile module for its own inputs.
 */
import { Classes, WorkflowValidationError } from '@openworkflowspec/sdk';
import { isRecord } from '../object-keys';
import type { OwsWorkflow } from './workflow-profile';

function sdkError(prefix: string, error: unknown): Error {
  const message = error instanceof WorkflowValidationError ? error.message : String(error);
  return new Error(`${prefix}: ${message}`);
}

export function parseOwsWorkflowJsonWithSdk(source: string): OwsWorkflow {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    throw new Error('OWS workflows must be JSON.');
  }
  if (!isRecord(parsed) || !isRecord(parsed.document) || !Array.isArray(parsed.do)) {
    throw new Error('Expected an OWS workflow document.');
  }
  try {
    const normalized = new Classes.Workflow(parsed as OwsWorkflow).normalize() as OwsWorkflow;
    new Classes.Workflow(normalized).validate();
    return normalized;
  } catch (error) {
    throw sdkError('Invalid OWS workflow', error);
  }
}

export function normalizeOwsWorkflowWithSdk(workflow: OwsWorkflow): OwsWorkflow {
  try {
    const normalized = new Classes.Workflow(workflow).normalize() as OwsWorkflow;
    new Classes.Workflow(normalized).validate();
    return normalized;
  } catch (error) {
    throw sdkError('Invalid OWS workflow', error);
  }
}

export function serializeOwsWorkflowJsonWithSdk(workflow: OwsWorkflow): string {
  return Classes.Workflow.serialize(normalizeOwsWorkflowWithSdk(workflow), 'json');
}
