import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ArazzoDocument, parseArazzoDocument, parseStructuredText } from '../document';
import type { ArazzoHttpCall, ArazzoHttpResult } from '../executor';
import type { ArazzoSources } from '../sources';

export const FIXTURES = join(__dirname, 'fixtures');

export function fixtureText(name: string): string {
  return readFileSync(join(FIXTURES, name), 'utf8');
}

export function loadFixture(name: string): ArazzoDocument {
  return parseArazzoDocument(fixtureText(name));
}

/** Loads sources by name → fixture file name. */
export function loadSources(
  map: Record<string, { file: string; type: 'openapi' | 'asyncapi' }>
): ArazzoSources {
  const sources: ArazzoSources = {};
  for (const [name, { file, type }] of Object.entries(map)) {
    sources[name] = {
      type,
      url: `./${file}`,
      document: parseStructuredText(fixtureText(file), file),
    };
  }
  return sources;
}

export function json(
  statusCode: number,
  body: unknown,
  headers: Record<string, string> = {}
): ArazzoHttpResult {
  return {
    statusCode,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  };
}

export type Route = (call: ArazzoHttpCall, url: URL) => ArazzoHttpResult | undefined;

/** A fake HTTP dispatcher that answers from a route list and records calls. */
export function fakeHttp(routes: Route[]) {
  const calls: ArazzoHttpCall[] = [];
  return {
    calls,
    async http(call: ArazzoHttpCall): Promise<ArazzoHttpResult> {
      calls.push(call);
      const url = new URL(call.url);
      for (const route of routes) {
        const result = route(call, url);
        if (result) return result;
      }
      return json(404, { error: 'not found' });
    },
  };
}

/**
 * The upstream pet-coupons example passes `pet_id` to getPetCoupons, whose
 * OpenAPI path parameter is `petId`; validation reports it. This copy fixes
 * only that name so the workflow can run as its authors intended.
 */
export function petCouponsRunnable(): ArazzoDocument {
  const document = loadFixture('pet-coupons.arazzo.yaml');
  const step = document.workflows[0]?.steps.find(
    (candidate) => candidate.stepId === 'find-coupons'
  );
  const parameter = step?.parameters?.[0] as { name: string } | undefined;
  if (parameter?.name === 'pet_id') parameter.name = 'petId';
  return document;
}
