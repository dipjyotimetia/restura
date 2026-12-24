import { referencedGlobals } from '@shared/scripts/script-migrations';
import type { Collection, CollectionItem } from '@/types';
import type { ImportWarning } from './types';

/** Script globals of other clients that the Restura sandbox does not have. */
const FOREIGN_GLOBALS = {
  Bruno: ['bru', 'req', 'res', 'test', 'expect'],
  Hoppscotch: ['pw', 'hopp'],
  Insomnia: ['insomnia'],
} as const;

/**
 * Only Postman's `pm.*` has a counterpart in Restura. A script written for
 * another client is imported as it is and stops at its first own global, so
 * the review names every request, folder and collection that holds one.
 */
export function foreignScriptWarnings(
  tool: keyof typeof FOREIGN_GLOBALS,
  collection: Collection
): ImportWarning[] {
  const warnings: ImportWarning[] = [];
  const check = (name: string, node: object) => {
    const { preRequestScript, testScript } = node as {
      preRequestScript?: string;
      testScript?: string;
    };
    const used = new Set(
      [preRequestScript, testScript].flatMap((script) =>
        referencedGlobals(script ?? '', FOREIGN_GLOBALS[tool])
      )
    );
    if (used.size === 0) return;
    warnings.push({
      kind: 'unmodelled-construct',
      construct: 'foreign-script-api',
      requestName: name,
      detail: `Script uses ${tool}'s ${[...used].join(', ')}, which Restura doesn't have, so it will fail until you rewrite it with rs.*`,
    });
  };
  const visit = (items: readonly CollectionItem[]) => {
    for (const item of items) {
      check(item.name, item);
      if (item.request) check(item.name, item.request);
      visit(item.items ?? []);
    }
  };
  check(collection.name, collection);
  visit(collection.items);
  return warnings;
}
