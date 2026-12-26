import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { UndoableUpdate } from '../../hooks/useUndoable';
import type { WorkflowFlowModel } from '../../lib/owsFlowMapper';
import { WorkflowCanvas } from '../WorkflowCanvas';

const MODEL: WorkflowFlowModel = {
  blocks: [
    { id: 'b1', name: 'wait-1', kind: 'wait', position: { x: 0, y: 0 }, wait: { milliseconds: 0 } },
  ],
};

let current: WorkflowFlowModel = MODEL;
const onChange = vi.fn<(model: WorkflowFlowModel, update?: UndoableUpdate) => void>();

function Harness({ initial = MODEL }: { initial?: WorkflowFlowModel }) {
  const [model, setModel] = useState(initial);
  current = model;
  return (
    <WorkflowCanvas
      collectionId="c1"
      model={model}
      onChange={(next, update) => {
        onChange(next, update);
        setModel(next);
      }}
    />
  );
}

const EMPTY: WorkflowFlowModel = { blocks: [] };
const add = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
/** The graph node whose kind and detail read as `text`, e.g. "Wait wait1". */
const node = (text: string) => {
  const found = [...document.querySelectorAll<HTMLElement>('.react-flow__node')].find(
    (item) =>
      [...item.querySelectorAll('.workflow-canvas__node-label > *')]
        .map((part) => part.textContent)
        .join(' ') === text
  );
  if (!found) throw new Error(`no node "${text}"`);
  return found;
};
const edit = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('WorkflowCanvas', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    onChange.mockClear();
    useCollectionStore.setState({ collections: [] });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('marks the end node as soon as the workflow gets an output', () => {
    render(<Harness />);
    expect(node('End')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Output' }));

    expect(node('End returns output')).toBeInTheDocument();
  });

  it.each([
    ['Sequence', 'sequence1', { kind: 'do', children: [{ kind: 'wait' }] }, 'Sequence 1 block'],
    [
      'For each',
      'each1',
      { kind: 'for', for: { each: 'item', at: 'index', in: '${.value}' } },
      'For each ${.value}',
    ],
    [
      'Try and catch',
      'try1',
      { kind: 'try', catchAs: 'error', catchChildren: [{ set: { recovered: true } }] },
      'Try and catch 1 block',
    ],
    ['Null', 'set1', { kind: 'set', set: { value: null } }, 'Set value set1'],
    ['Wait', 'wait1', { kind: 'wait', wait: { milliseconds: 0 } }, 'Wait wait1'],
    ['Condition', 'sequence1', { kind: 'do', condition: '${.value}' }, 'Condition 1 block'],
  ])('adds a %s block, labels its node and selects it', (button, name, block, label) => {
    render(<Harness initial={EMPTY} />);
    add(button);

    expect(current.blocks).toHaveLength(1);
    expect(current.blocks[0]).toMatchObject({ name, ...block });
    expect(node(label)).toBeInTheDocument();
    expect(screen.getByLabelText('Block name')).toHaveValue(name);
  });

  it('puts requests, values and waits into the selected loop, in place of its filler', () => {
    render(<Harness initial={EMPTY} />);
    add('For each');
    expect(screen.getByText('Runs once per item')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('New requests, values and waits go here.');
    add('Wait');
    add('String');
    expect(current.blocks).toHaveLength(1);
    expect(current.blocks[0]?.children).toMatchObject([
      { name: 'wait1', kind: 'wait' },
      { name: 'set1', set: { value: 'text' } },
    ]);
    expect(node('For each ${.value}')).toBeInTheDocument();
    expect(screen.getByLabelText('Block name')).toHaveValue('each1');

    add('Remove wait1');
    expect(current.blocks[0]?.children).toHaveLength(1);
    // The last one stays: a path cannot be empty.
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
    // Another container goes on the path itself.
    add('Sequence');
    expect(current.blocks.map((block) => block.name)).toEqual(['each1', 'sequence1']);
  });

  it('fills the attempt and the recovery of a try', () => {
    render(<Harness initial={EMPTY} />);
    add('Try and catch');
    add('Null');
    fireEvent.click(screen.getByRole('radio', { name: 'Recovery' }));
    expect(screen.getByRole('list', { name: 'Blocks inside try1' })).toHaveTextContent('recover1');
    add('Wait');
    expect(current.blocks).toMatchObject([
      { children: [{ name: 'set1' }], catchChildren: [{ name: 'wait1' }] },
    ]);
  });

  it.each([
    ['String', 'text'],
    ['Record', {}],
    ['Path', '${.value}'],
    ['Template', 'Result: ${.value}'],
  ])('adds a data block from %s', (button, value) => {
    render(<Harness initial={EMPTY} />);
    add(button);
    expect(current.blocks[0]?.set).toEqual({ value });
  });

  it('numbers blocks of the same kind', () => {
    render(<Harness />);
    add('Wait');
    expect(current.blocks.map((block) => block.name)).toEqual(['wait-1', 'wait1']);
  });

  it('edits the name and condition, and records typing as one undo step per field', () => {
    render(<Harness initial={EMPTY} />);
    add('Wait');
    const { id } = current.blocks[0]!;

    screen.getByLabelText('Block name').focus();
    edit('Block name', 'pause');
    expect(onChange.mock.lastCall?.[1]).toEqual({ coalesce: `field:workflow-block-name:${id}` });
    edit('Run when (optional)', '${.enabled}');
    expect(current.blocks[0]).toMatchObject({ name: 'pause', condition: '${.enabled}' });

    edit('Run when (optional)', '');
    expect(current.blocks[0]?.condition).toBeUndefined();
  });

  it('never stores a negative or non-numeric wait', () => {
    render(<Harness initial={EMPTY} />);
    add('Wait');
    edit('Wait (milliseconds)', '250');
    expect(current.blocks[0]?.wait).toEqual({ milliseconds: 250 });
    edit('Wait (milliseconds)', '-5');
    expect(current.blocks[0]?.wait).toEqual({ milliseconds: 0 });
    edit('Wait (milliseconds)', '');
    expect(current.blocks[0]?.wait).toEqual({ milliseconds: 0 });
  });

  it('renames a stored value without losing it, and ignores a blank name', () => {
    render(<Harness initial={EMPTY} />);
    add('String');
    edit('Store as', 'token');
    expect(current.blocks[0]?.set).toEqual({ token: 'text' });
    edit('Store as', '  ');
    expect(current.blocks[0]?.set).toEqual({ token: 'text' });
  });

  it('keeps renaming the same key when the block stores several', () => {
    const block = { id: 's', name: 'set-1', kind: 'set', position: { x: 0, y: 0 } } as const;
    render(<Harness initial={{ blocks: [{ ...block, set: { a: 1, b: 2 } }] }} />);
    fireEvent.click(node('Set value set-1'));

    edit('Store as', 'x');
    edit('Store as', 'xy');
    expect(Object.entries(current.blocks[0]?.set ?? {})).toEqual([
      ['xy', 1],
      ['b', 2],
    ]);

    // Another key's name is held in the field but never overwrites that key.
    edit('Store as', 'b');
    expect(current.blocks[0]?.set).toEqual({ xy: 1, b: 2 });
    expect(screen.getByLabelText('Store as')).toHaveValue('b');
    expect(screen.getByLabelText('Store as')).toBeInvalid();
    fireEvent.blur(screen.getByLabelText('Store as'));
    expect(screen.getByLabelText('Store as')).toHaveValue('xy');
  });

  it('keeps renaming the same key when another one looks like a number', () => {
    const block = { id: 's', name: 'set-1', kind: 'set', position: { x: 0, y: 0 } } as const;
    render(<Harness initial={{ blocks: [{ ...block, set: { '1': 'x', '2': 'y' } }] }} />);
    fireEvent.click(node('Set value set-1'));
    edit('Store as', 'a');
    edit('Store as', 'ab');
    expect(current.blocks[0]?.set).toEqual({ ab: 'x', '2': 'y' });
  });

  it('never reuses the name of a block that is still there', () => {
    render(<Harness initial={EMPTY} />);
    add('Wait');
    add('Wait');
    fireEvent.click(node('Wait wait1'));
    expect(screen.getByRole('complementary', { name: 'Block settings' })).toBeInTheDocument();
    add('Delete block');
    add('Wait');
    expect(current.blocks.map((block) => block.name)).toEqual(['wait2', 'wait1']);
  });

  it('edits a loop and drops the index when its name is cleared', () => {
    render(<Harness initial={EMPTY} />);
    add('For each');
    edit('Array path', '${.orders}');
    edit('Item name', 'order');
    edit('Index name', 'i');
    expect(current.blocks[0]?.for).toEqual({ each: 'order', at: 'i', in: '${.orders}' });
    edit('Index name', '');
    expect(current.blocks[0]?.for).toEqual({ each: 'order', in: '${.orders}' });
  });

  it('fills in defaults for blocks that lack their details', () => {
    render(
      <Harness
        initial={{
          blocks: [
            { id: 'f', name: 'each-1', kind: 'for', position: { x: 0, y: 0 } },
            { id: 'c', name: 'request-1', kind: 'call', position: { x: 0, y: 140 } },
            { id: 's', name: 'set-1', kind: 'set', position: { x: 0, y: 280 } },
            { id: 'd', name: 'sequence-1', kind: 'do', position: { x: 0, y: 420 } },
            { id: 't', name: 'try-1', kind: 'try', position: { x: 0, y: 560 } },
            { id: 'w', name: 'wait-1', kind: 'wait', position: { x: 0, y: 700 } },
          ],
        }}
      />
    );
    fireEvent.click(node('For each No array'));
    expect(screen.getByLabelText('Array path')).toHaveValue('${.value}');
    expect(screen.getByLabelText('Item name')).toHaveValue('item');
    expect(screen.getByLabelText('Index name')).toHaveValue('');
    edit('Array path', '${.rows}');
    expect(current.blocks[0]?.for).toEqual({ each: 'item', in: '${.rows}' });

    fireEvent.click(node('HTTP No request'));
    expect(screen.getByText(/No saved request is linked/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Run when (optional)')).not.toBeInTheDocument();

    fireEvent.click(node('Set value set-1'));
    edit('Store as', 'answer');
    expect(current.blocks[2]?.set).toEqual({ answer: null });

    fireEvent.click(node('Sequence 0 blocks'));
    expect(screen.getByRole('list', { name: 'Blocks inside sequence-1' })).toBeEmptyDOMElement();
    fireEvent.click(node('Try and catch 0 blocks'));
    expect(screen.getByRole('radio', { name: 'Attempt' })).toBeChecked();
    fireEvent.click(node('Wait wait-1'));
    expect(screen.getByLabelText('Wait (milliseconds)')).toHaveValue(0);
  });

  it.each([
    ['Item name', 'row', { each: 'row', in: '${.value}' }],
    ['Index name', 'i', { each: 'item', at: 'i', in: '${.value}' }],
  ])('completes a loop without settings when its %s is edited', (label, value, loop) => {
    render(
      <Harness
        initial={{ blocks: [{ id: 'f', name: 'each-1', kind: 'for', position: { x: 0, y: 0 } }] }}
      />
    );
    fireEvent.click(node('For each No array'));
    edit(label, value);
    expect(current.blocks[0]?.for).toEqual(loop);
  });

  it('deletes the selected block from the button and the keyboard, but not while typing', () => {
    render(<Harness initial={EMPTY} />);
    add('Wait');
    add('Null');

    fireEvent.keyDown(screen.getByLabelText('Block name'), { key: 'Backspace' });
    fireEvent.keyDown(document.body, { key: 'a' });
    expect(current.blocks).toHaveLength(2);

    fireEvent.keyDown(document.body, { key: 'Delete' });
    expect(current.blocks.map((block) => block.name)).toEqual(['wait1']);
    expect(screen.queryByRole('complementary', { name: 'Block settings' })).toBeNull();

    fireEvent.click(node('Wait wait1'));
    expect(screen.getByRole('complementary', { name: 'Block settings' })).toBeInTheDocument();
    add('Delete block');
    expect(current.blocks).toEqual([]);
  });

  it('binds saved HTTP and GraphQL requests by their encoded path', () => {
    const request = (id: string, name: string, method: string, body: object) => ({
      id,
      name,
      type: 'request' as const,
      request: {
        id,
        name,
        type: 'http',
        method,
        url: 'https://x.test',
        headers: [],
        params: [],
        body,
        auth: { type: 'none' },
      },
    });
    useCollectionStore.setState({
      collections: [
        {
          id: 'c1',
          name: 'Shop',
          items: [
            {
              id: 'folder',
              name: 'My orders',
              type: 'folder',
              items: [request('r1', 'List', 'GET', { type: 'none' })],
            },
            request('r2', 'Query', 'POST', { type: 'graphql', raw: '{}' }),
          ],
        } as never,
      ],
    });
    render(<Harness initial={EMPTY} />);
    expect(screen.queryByText('No saved HTTP requests.')).not.toBeInTheDocument();

    const palette = screen.getByRole('button', { name: /^GET/ });
    expect(palette).toHaveTextContent(/List$/);
    expect(palette).not.toHaveTextContent('My orders');
    expect(palette).toHaveAttribute('title', 'My orders / List');
    add(/^GET/);
    expect(current.blocks[0]).toMatchObject({
      kind: 'call',
      method: 'GET',
      binding: { kind: 'saved-request', call: 'http', resourceId: 'My%20orders/List' },
    });
    expect(current.blocks[0]?.binding).not.toHaveProperty('protocol');
    expect(node('GET List')).toBeInTheDocument();
    expect(within(node('GET List')).getByTitle('My orders/List')).toBeInTheDocument();

    add(/^GQL/);
    expect(current.blocks[1]?.binding).toMatchObject({ protocol: 'graphql', resourceId: 'Query' });
    expect(node('GQL Query')).toBeInTheDocument();
  });

  it('moves a block with the arrow keys as one undo step per block', () => {
    render(<Harness />);
    add('Null');
    const other = current.blocks[1]?.position;
    const wait = node('Wait wait-1');
    fireEvent.click(wait);
    fireEvent.keyDown(wait, { key: 'ArrowRight' });

    expect(current.blocks[0]?.position.x).toBeGreaterThan(0);
    expect(current.blocks[1]?.position).toEqual(other);
    expect(onChange.mock.lastCall?.[1]).toEqual({ coalesce: 'move:b1' });
  });

  it('saves a pan of the canvas outside the undo history, and only when it moved', async () => {
    const { container } = render(<Harness />);
    const pane = container.querySelector('.react-flow__pane');
    if (!pane) throw new Error('no pane');
    const zoom = (deltaY: number) => fireEvent.wheel(pane, { deltaY, clientX: 10, clientY: 10 });

    zoom(-100);
    await new Promise((resolve) => setTimeout(resolve, 250));
    onChange.mockClear();
    zoom(-100);
    await waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          viewport: expect.objectContaining({ zoom: expect.any(Number) }),
        }),
        { history: false }
      )
    );
  });

  it('has no minimap for a graph that fits the view', () => {
    const { container } = render(<Harness />);
    expect(container.querySelector('.react-flow__minimap')).toBeNull();
  });

  it('warns when the name of a request keeps later steps from reading it', () => {
    const block = { id: 'c', kind: 'call', position: { x: 0, y: 0 }, method: 'GET' } as const;
    render(<Harness initial={{ blocks: [{ ...block, name: 'request1' }] }} />);
    fireEvent.click(node('GET No request'));
    expect(screen.queryByText(/cannot read this response/)).toBeNull();
    edit('Block name', 'my request');
    expect(screen.getByText(/cannot read this response/)).toBeInTheDocument();
  });

  it('shows the blocks of a long graph on the minimap once React Flow has measured them', async () => {
    vi.stubGlobal(
      'DOMMatrixReadOnly',
      class {
        m22 = 1;
      }
    );
    vi.stubGlobal(
      'ResizeObserver',
      class {
        callback: (entries: unknown[]) => void;
        constructor(callback: (entries: unknown[]) => void) {
          this.callback = callback;
        }
        observe(target: Element) {
          queueMicrotask(() => act(() => this.callback([{ target }])));
        }
        unobserve() {}
        disconnect() {}
      }
    );
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(220);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(40);
    const many = Array.from({ length: 13 }, (_, n) => ({
      ...MODEL.blocks[0]!,
      id: `b${n}`,
      name: `wait${n}`,
      position: { x: 0, y: n * 140 },
    }));
    const { container } = render(<Harness initial={{ blocks: many }} />);

    // Start, the blocks and the end.
    await waitFor(() =>
      expect(container.querySelectorAll('.react-flow__minimap-node')).toHaveLength(15)
    );
    expect(onChange).not.toHaveBeenCalled();
  });
});
