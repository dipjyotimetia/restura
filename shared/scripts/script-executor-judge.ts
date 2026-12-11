import type { JudgeAnchor, JudgeCriterion, JudgeRequestInput } from '@shared/protocol/ai/judge';

/**
 * The `rs.judge(output, opts)` request from the sandbox's `opts` (already
 * deep-copied out of QuickJS by `vm.dump`). Unknown or mistyped options are
 * dropped; `rubric` defaults to ''.
 */
export function judgeRequestInput(output: string, optsRaw: unknown): JudgeRequestInput {
  const opts = optsRaw && typeof optsRaw === 'object' ? (optsRaw as Record<string, unknown>) : {};
  const rubric = typeof opts.rubric === 'string' ? opts.rubric : '';
  const reference = typeof opts.reference === 'string' ? opts.reference : undefined;
  const passThreshold = typeof opts.passThreshold === 'number' ? opts.passThreshold : undefined;
  // Hardened judge knobs: multi-criteria rubric, self-consistency sampling,
  // calibration anchors.
  const criteria = Array.isArray(opts.criteria) ? (opts.criteria as JudgeCriterion[]) : undefined;
  const anchors = Array.isArray(opts.anchors) ? (opts.anchors as JudgeAnchor[]) : undefined;
  const samples = typeof opts.samples === 'number' ? opts.samples : undefined;
  return {
    output,
    rubric,
    ...(criteria && { criteria }),
    ...(samples !== undefined && { samples }),
    ...(anchors && { anchors }),
    ...(reference !== undefined && { reference }),
    ...(passThreshold !== undefined && { passThreshold }),
  };
}
