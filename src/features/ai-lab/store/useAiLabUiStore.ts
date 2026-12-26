import { v4 as uuidv4 } from 'uuid';
import { create } from 'zustand';
import { writeUrlChoice } from '@/hooks/useUrlChoice';
import type { DatasetDraft, EditableCase } from '../lib/datasetDraft';
import type { EffortChoice } from '../lib/generationOptions';
import type { AiToolDef, ScorerConfig } from '../types';

/**
 * Session-scoped AI Lab UI state. Deliberately NOT persisted: a module-level
 * Zustand store survives sub-tab switches and route changes (the two ways
 * users kept losing work — every AI Lab sub-tab unmounts on switch), while an
 * app restart intentionally starts fresh.
 *
 * Holds three kinds of state:
 *  1. the last open section (so leaving /ai-lab and coming back doesn't reset
 *     you to Playground). The section is also in the URL (`#/ai-lab?view=evals`),
 *     which wins while the AI Lab is open,
 *  2. cross-tab selection handoffs ("View report" jumps to Reports with the
 *     run selected; dataset dialogs select the dataset they created),
 *  3. form drafts for Playground / Evals / Arena, which used to be component
 *     state and evaporated on every tab switch.
 */

export const AI_LAB_TABS = [
  'playground',
  'agents',
  'datasets',
  'evals',
  'arena',
  'reports',
  'providers',
] as const;

export type AiLabTab = (typeof AI_LAB_TABS)[number];

/** Puts the section in the URL, unless a toast's action asked for it from another route. */
function atTab(tab: AiLabTab): { tab: AiLabTab } {
  if (window.location.hash.startsWith('#/ai-lab')) writeUrlChoice('view', tab);
  return { tab };
}

export type EvalTargetMode = 'text' | 'http' | 'graphql';

export interface PlaygroundDraft {
  system: string;
  user: string;
  varsText: string;
  /** Selected `providerConfigId:model` keys. */
  selected: string[];
  /** Raw input for the optional max-output-tokens cap ('' = provider default). */
  maxTokensText: string;
  /** Session-only override: skip the secret check for cloud providers (default off). */
  sendUnredactedToCloud?: boolean;
  /** Reasoning effort ('' = provider default). */
  effort?: EffortChoice;
  /** Optional JSON Schema the reply must match ('' = none). */
  responseSchemaText?: string;
  /** Sampling temperature ('' = provider default). */
  temperatureText?: string;
  /** Tool definitions offered to every model, as a JSON array ('' = none). */
  toolsText?: string;
}

export interface EvalDraft {
  /** Stable eval-config id — re-running overwrites instead of accumulating. */
  configId: string;
  name: string;
  system: string;
  user: string;
  datasetId: string;
  selected: string[];
  scorers: ScorerConfig[];
  concurrency: number;
  targetMode: EvalTargetMode;
  sendUnredactedToCloud?: boolean;
  /** Pass threshold as a whole percent (1-100) of scored cells. */
  passThresholdPct: number;
  /** Tool definitions offered to the model (needed by the tool-call scorer). */
  tools: AiToolDef[];
  /** Reasoning effort ('' = provider default). */
  effort?: EffortChoice;
  /** Run Anthropic and OpenAI models through their batch APIs. */
  batch?: boolean;
}

export interface ArenaDraft {
  datasetId: string;
  selected: string[];
  judgeKey: string;
  system: string;
  concurrency: number;
  sendUnredactedToCloud?: boolean;
}

/** The Agents tab's work buffer: the suite (or bundle) as JSON text. */
export interface AgentDraft {
  /** The saved suite being edited; null for a new suite or a bundle. */
  activeId: string | null;
  text: string;
  /** `text` as last loaded or saved; a difference means unsaved edits. */
  baseline: string;
}

const defaultPlaygroundDraft = (): PlaygroundDraft => ({
  system: 'You are a helpful assistant.',
  user: 'Explain {{topic}} in one sentence.',
  varsText: '{\n  "topic": "HTTP caching"\n}',
  selected: [],
  maxTokensText: '',
  sendUnredactedToCloud: false,
});

const defaultEvalDraft = (): EvalDraft => ({
  configId: uuidv4(),
  name: 'My eval',
  system: 'You are concise.',
  user: 'Capital of {{country}}?',
  datasetId: '',
  selected: [],
  scorers: [],
  concurrency: 4,
  targetMode: 'text',
  sendUnredactedToCloud: false,
  passThresholdPct: 100,
  tools: [],
});

const defaultArenaDraft = (): ArenaDraft => ({
  datasetId: '',
  selected: [],
  judgeKey: '',
  system: '',
  concurrency: 4,
  sendUnredactedToCloud: false,
});

interface AiLabUiState {
  tab: AiLabTab;
  setTab: (tab: AiLabTab) => void;

  /**
   * Report run to show in the Reports tab (null = newest). Changing the run
   * always clears the per-case drill-down — a case selection is meaningless
   * across runs, and call sites kept having to remember to clear it.
   */
  reportRunId: string | null;
  setReportRunId: (id: string | null) => void;
  /** Case drilled into in the Reports tab (null = none). */
  reportDrillCaseId: string | null;
  setReportDrillCaseId: (id: string | null) => void;
  /** Convenience: select a run and jump to the Reports tab in one action. */
  openReport: (runId: string) => void;

  /** Dataset selected in the Datasets tab. */
  datasetId: string | null;
  setDatasetId: (id: string | null) => void;
  /** Select a dataset and jump to the Datasets tab. */
  openDataset: (datasetId: string) => void;

  /**
   * The Datasets tab's unsaved work buffer (see lib/datasetDraft). Held here
   * — like every other tab draft — so leaving the sub-tab doesn't discard
   * dirty edits; null until a dataset is opened.
   */
  datasetDraft: DatasetDraft | null;
  setDatasetDraft: (draft: DatasetDraft | null) => void;
  patchDatasetDraft: (patch: Partial<DatasetDraft>) => void;
  /** Functional case update; marks the draft dirty. */
  updateDatasetDraftCases: (updater: (cases: EditableCase[]) => EditableCase[]) => void;

  /** Arena run shown in the results pane (null = latest). */
  arenaRunId: string | null;
  setArenaRunId: (id: string | null) => void;

  playgroundDraft: PlaygroundDraft;
  patchPlaygroundDraft: (patch: Partial<PlaygroundDraft>) => void;

  evalDraft: EvalDraft;
  patchEvalDraft: (patch: Partial<EvalDraft>) => void;
  /** Replace the whole draft (loading a saved eval / starting a new one). */
  setEvalDraft: (draft: EvalDraft) => void;
  newEvalDraft: () => void;

  /** Null until the Agents tab first opens. */
  agentDraft: AgentDraft | null;
  setAgentDraft: (draft: AgentDraft) => void;

  arenaDraft: ArenaDraft;
  patchArenaDraft: (patch: Partial<ArenaDraft>) => void;
}

export const useAiLabUiStore = create<AiLabUiState>()((set) => ({
  tab: 'playground',
  setTab: (tab) => set(atTab(tab)),

  reportRunId: null,
  setReportRunId: (id) => set({ reportRunId: id, reportDrillCaseId: null }),
  reportDrillCaseId: null,
  setReportDrillCaseId: (id) => set({ reportDrillCaseId: id }),
  openReport: (runId) => set({ reportRunId: runId, reportDrillCaseId: null, ...atTab('reports') }),

  datasetId: null,
  setDatasetId: (id) => set({ datasetId: id }),
  openDataset: (datasetId) => set({ datasetId, ...atTab('datasets') }),

  datasetDraft: null,
  setDatasetDraft: (draft) => set({ datasetDraft: draft }),
  patchDatasetDraft: (patch) =>
    set((s) => (s.datasetDraft ? { datasetDraft: { ...s.datasetDraft, ...patch } } : {})),
  updateDatasetDraftCases: (updater) =>
    set((s) =>
      s.datasetDraft
        ? { datasetDraft: { ...s.datasetDraft, cases: updater(s.datasetDraft.cases), dirty: true } }
        : {}
    ),

  arenaRunId: null,
  setArenaRunId: (id) => set({ arenaRunId: id }),

  playgroundDraft: defaultPlaygroundDraft(),
  patchPlaygroundDraft: (patch) =>
    set((s) => ({ playgroundDraft: { ...s.playgroundDraft, ...patch } })),

  evalDraft: defaultEvalDraft(),
  patchEvalDraft: (patch) => set((s) => ({ evalDraft: { ...s.evalDraft, ...patch } })),
  setEvalDraft: (draft) => set({ evalDraft: draft }),
  newEvalDraft: () => set({ evalDraft: defaultEvalDraft() }),

  agentDraft: null,
  setAgentDraft: (draft) => set({ agentDraft: draft }),

  arenaDraft: defaultArenaDraft(),
  patchArenaDraft: (patch) => set((s) => ({ arenaDraft: { ...s.arenaDraft, ...patch } })),
}));
