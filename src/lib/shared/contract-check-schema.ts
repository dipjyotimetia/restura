import { z } from 'zod';

/**
 * Rehydrate schema for `Response.contract` (shared/contracts/check.ts
 * `ContractCheck`). Kept in step by the console-entry drift check
 * (src/lib/shared/__tests__/console-entry-schema.test.ts).
 */
export const ContractCheckSchema = z.object({
  status: z.enum(['pass', 'fail', 'skipped']),
  operationId: z.string().optional(),
  pathTemplate: z.string().optional(),
  matchedResponseKey: z.string().nullable().optional(),
  violations: z.array(
    z.object({
      path: z.string(),
      message: z.string(),
      keyword: z.string().optional(),
    })
  ),
  reason: z.string().optional(),
});
