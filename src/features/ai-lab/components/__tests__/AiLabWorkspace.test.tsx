import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAiLabStore } from '../../store/useAiLabStore';
import { useAiLabUiStore } from '../../store/useAiLabUiStore';
import AiLabWorkspace from '../AiLabWorkspace';

vi.mock('@/lib/shared/platform', () => ({ isElectron: () => true, getPlatform: () => 'darwin' }));
vi.mock('../Playground', () => ({ Playground: () => <div>Playground view</div> }));
vi.mock('../DatasetEditor', () => ({ DatasetEditor: () => <div>Datasets view</div> }));
vi.mock('../EvalBuilder', () => ({ EvalBuilder: () => <div>Evals view</div> }));
vi.mock('../Arena', () => ({ Arena: () => <div>Arena view</div> }));
vi.mock('../ReportView', () => ({ ReportView: () => <div>Reports view</div> }));
vi.mock('../ProviderManager', () => ({ ProviderManager: () => <div>Models view</div> }));

describe('AiLabWorkspace', () => {
  beforeEach(() => {
    useAiLabStore.setState({
      providers: {},
      prompts: {},
      datasets: {},
      evalConfigs: {},
      favoriteModelKeys: [],
      recentModelKeys: [],
      runReports: {},
    });
    useAiLabUiStore.setState({ tab: 'playground' });
  });

  const step = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });

  it('counts an agent run report as a run', () => {
    useAiLabStore.setState({
      runReports: {
        agent: {
          id: 'agent',
          kind: 'agent-suite',
          name: 'Agent',
          startedAt: 1,
          finishedAt: 2,
          status: 'passed',
          suite: {
            schemaVersion: 2,
            id: 'suite',
            name: 'Suite',
            mode: 'regression',
            agents: [],
            tasks: [],
            graders: [],
            trials: 1,
          },
          payload: {
            suiteId: 'suite',
            status: 'passed',
            results: [],
            summary: {
              total: 0,
              passed: 0,
              failed: 0,
              errors: 0,
              cancelled: 0,
              passRate: 0,
              confidence95: { low: 0, high: 0 },
              passAtK: {},
              passToK: {},
              reliabilityByCase: [],
            },
          },
        },
      },
    });
    render(
      <MemoryRouter>
        <AiLabWorkspace />
      </MemoryRouter>
    );
    expect(step('Run an eval')).toHaveTextContent('(done)');
    expect(step('Add a model')).toHaveTextContent('(to do)');
  });

  it('opens a section from the navigation', () => {
    render(
      <MemoryRouter>
        <AiLabWorkspace />
      </MemoryRouter>
    );

    expect(screen.getByRole('navigation', { name: 'AI Lab sections' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Models' }));
    expect(screen.getByText('Models view')).toBeVisible();
  });
});

describe('AiLabWorkspace tab shortcuts', () => {
  beforeEach(() => {
    useAiLabUiStore.setState({ tab: 'playground' });
  });

  it('switches tabs with Alt+digit', () => {
    render(
      <MemoryRouter>
        <AiLabWorkspace />
      </MemoryRouter>
    );
    fireEvent.keyDown(window, { code: 'Digit2', altKey: true });
    expect(useAiLabUiStore.getState().tab).not.toBe('playground');
  });

  it('ignores Alt+digit while a dialog is open', () => {
    render(
      <MemoryRouter>
        <AiLabWorkspace />
      </MemoryRouter>
    );
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('data-state', 'open');
    document.body.appendChild(dialog);
    try {
      fireEvent.keyDown(window, { code: 'Digit2', altKey: true });
      expect(useAiLabUiStore.getState().tab).toBe('playground');
    } finally {
      dialog.remove();
    }
  });
});

describe('AiLabWorkspace first-run checklist', () => {
  it('lists the getting-started steps and opens Models from the first one', () => {
    useAiLabUiStore.setState({ tab: 'playground' });
    render(
      <MemoryRouter>
        <AiLabWorkspace />
      </MemoryRouter>
    );
    const section = screen.getByRole('region', { name: 'Getting started' });
    expect(within(section).getAllByText('(to do)')).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: /Add a model/ }));
    expect(useAiLabUiStore.getState().tab).toBe('providers');
  });
});

describe('AiLabWorkspace section in the URL', () => {
  const show = (hash: string) => {
    window.history.replaceState(null, '', hash);
    return render(
      <MemoryRouter>
        <AiLabWorkspace />
      </MemoryRouter>
    );
  };
  beforeEach(() => useAiLabUiStore.setState({ tab: 'playground' }));
  afterEach(() => window.history.replaceState(null, '', '#/'));

  it('opens the section a link names, over the last open one', () => {
    show('#/ai-lab?view=evals');
    expect(screen.getByText('Evals view')).toBeVisible();
    expect(useAiLabUiStore.getState().tab).toBe('evals');
  });

  it('writes the section for a click, a shortcut and a jump from another section', () => {
    show('#/ai-lab');
    expect(window.location.hash).toBe('#/ai-lab?view=playground');
    fireEvent.click(screen.getByRole('button', { name: 'Datasets' }));
    expect(window.location.hash).toBe('#/ai-lab?view=datasets');
    expect(screen.getByText('Datasets view')).toBeVisible();
    fireEvent.keyDown(window, { code: 'Digit5', altKey: true });
    expect(window.location.hash).toBe('#/ai-lab?view=arena');
    act(() => useAiLabUiStore.getState().openReport('run-1'));
    expect(window.location.hash).toBe('#/ai-lab?view=reports');
    expect(screen.getByText('Reports view')).toBeVisible();
  });

  it('comes back to the last open section, and ignores one it does not know', () => {
    show('#/ai-lab?view=arena').unmount();
    show('#/ai-lab').unmount();
    expect(window.location.hash).toBe('#/ai-lab?view=arena');
    show('#/ai-lab?view=nothing');
    expect(screen.getByText('Arena view')).toBeVisible();
  });

  it('leaves the URL of the request workspace alone', () => {
    window.history.replaceState(null, '', '#/?panel=history');
    useAiLabUiStore.getState().openDataset('ds-1');
    expect(window.location.hash).toBe('#/?panel=history');
    expect(useAiLabUiStore.getState().tab).toBe('datasets');
  });
});
