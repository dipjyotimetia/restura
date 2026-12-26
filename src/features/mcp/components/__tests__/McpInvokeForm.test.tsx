import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  flattenMcpArgumentFields,
  McpInvokeForm,
  type McpInvokeTab,
} from '@/features/mcp/components/McpInvokeForm';
import { mcpResolverForScope } from '@/features/mcp/lib/mcpArgumentVariables';
import type { McpToolDescriptor } from '@/types';

const tool: McpToolDescriptor = {
  name: 'set-config',
  inputSchema: {
    type: 'object',
    required: ['attempts'],
    properties: {
      attempts: { type: 'integer', description: 'Retry count' },
      enabled: { type: 'boolean' },
      options: { type: 'object' },
    },
  },
};

describe('McpInvokeForm', () => {
  it('has nothing to call while the Events tab is active', () => {
    render(
      <McpInvokeForm tab="events" tool={null} prompt={null} onCall={vi.fn()} onGet={vi.fn()} />
    );
    expect(screen.getByText('Choose a tool or prompt')).toBeInTheDocument();
  });

  it('keeps schema flattening at the invocation boundary', () => {
    expect(flattenMcpArgumentFields(tool.inputSchema)).toEqual([
      {
        name: 'attempts',
        type: 'integer',
        required: true,
        isComplex: false,
        description: 'Retry count',
      },
      { name: 'enabled', type: 'boolean', required: false, isComplex: false },
      { name: 'options', type: 'object', required: false, isComplex: true },
    ]);
  });

  it('derives the effective type: drops null, infers from enum/properties/items, anyOf is raw JSON', () => {
    const fields = flattenMcpArgumentFields({
      type: 'object',
      properties: {
        n: { type: ['integer', 'null'] },
        e: { enum: [1, 2] },
        o: { properties: { a: { type: 'string' } } },
        l: { items: { type: 'string' } },
        u: { anyOf: [{ type: 'string' }, { type: 'number' }] },
      },
    } as never);
    expect(fields.map((f) => [f.name, f.type, f.isComplex])).toEqual([
      ['n', 'integer', false],
      ['e', 'number', false],
      ['o', 'object', true],
      ['l', 'array', true],
      ['u', 'json', true],
    ]);
  });

  it('infers any/string/boolean types and handles null-only and multi-type unions', () => {
    const fields = flattenMcpArgumentFields({
      type: 'object',
      properties: {
        none: {},
        s: { enum: ['a', 'b'] },
        b: { enum: [true, false] },
        nullOnly: { type: 'null' },
        multi: { type: ['string', 'number'] },
        one: { oneOf: [{ type: 'string' }] },
        arrNull: { type: ['array', 'null'] },
        objEnum: { type: 'object', enum: ['x'] },
        odd: { enum: [{ a: 1 }, 'z'] },
      },
    } as never);
    expect(fields.map((f) => [f.name, f.type])).toEqual([
      ['none', 'any'],
      ['s', 'string'],
      ['b', 'boolean'],
      ['nullOnly', 'any'],
      ['multi', 'json'],
      ['one', 'string'],
      ['arrNull', 'array'],
      ['objEnum', 'object'],
      ['odd', 'any'],
    ]);
    // Complex types never get a select; scalar enums keep their typed values.
    expect(fields.find((f) => f.name === 'objEnum')?.enumValues).toBeUndefined();
    expect(fields.find((f) => f.name === 's')?.enumValues).toEqual(['a', 'b']);
    expect(fields.find((f) => f.name === 'odd')?.enumValueTypes).toEqual(['z']);
  });

  it('copies min/max/default and ignores non-numeric bounds', () => {
    const [f, g] = flattenMcpArgumentFields({
      type: 'object',
      required: ['n'],
      properties: {
        n: { type: 'number', minimum: 1, maximum: 5, default: 3 },
        m: { type: 'number', minimum: '1', maximum: null },
      },
    } as never);
    expect(f).toMatchObject({ minimum: 1, maximum: 5, defaultValue: 3, required: true });
    expect(g?.minimum).toBeUndefined();
    expect(g?.maximum).toBeUndefined();
    expect(flattenMcpArgumentFields(undefined)).toEqual([]);
  });

  it('sends a nullable integer as a number and keeps enum value types', () => {
    const onCall = vi.fn();
    const nullableTool = {
      name: 'nullable',
      inputSchema: {
        type: 'object',
        properties: { n: { type: ['integer', 'null'] }, e: { enum: [1, 2] } },
      },
    } as never;
    render(
      <McpInvokeForm
        tab="tools"
        tool={nullableTool}
        prompt={null}
        onCall={onCall}
        onGet={vi.fn()}
      />
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'n' }), { target: { value: '7' } });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Call tool' }));
    expect(onCall).toHaveBeenCalled();
    expect(onCall.mock.calls[0]![1]).toEqual({ n: 7, e: 2 });
  });

  it('uses canonical argument parsing before delegating an invocation', () => {
    const onCall = vi.fn();

    render(<McpInvokeForm tab="tools" tool={tool} prompt={null} onCall={onCall} onGet={vi.fn()} />);

    fireEvent.change(screen.getByRole('textbox', { name: 'attempts' }), {
      target: { value: '1.5' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Call tool' }));

    expect(onCall).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid integer.');
  });

  it('never reports arguments when seeding from saved values or the schema template', () => {
    const onToolArgumentsChange = vi.fn();
    const { rerender } = render(
      <McpInvokeForm
        tab="tools"
        tool={tool}
        prompt={null}
        onCall={vi.fn()}
        onGet={vi.fn()}
        toolArguments={{ attempts: 3, enabled: '', unknown: 'kept' }}
        onToolArgumentsChange={onToolArgumentsChange}
      />
    );
    expect(screen.getByRole('textbox', { name: 'attempts' })).toHaveValue('3');
    rerender(
      <McpInvokeForm
        tab="tools"
        tool={{ ...tool, name: 'other' }}
        prompt={null}
        onCall={vi.fn()}
        onGet={vi.fn()}
        onToolArgumentsChange={onToolArgumentsChange}
      />
    );
    expect(onToolArgumentsChange).not.toHaveBeenCalled();
  });

  it('persists every filled field on the first edit when there are no saved arguments', () => {
    const onToolArgumentsChange = vi.fn();
    render(
      <McpInvokeForm
        tab="tools"
        tool={tool}
        prompt={null}
        onCall={vi.fn()}
        onGet={vi.fn()}
        onToolArgumentsChange={onToolArgumentsChange}
      />
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'attempts' }), { target: { value: '4' } });
    expect(onToolArgumentsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ attempts: 4 })
    );
  });

  describe('behaviour annotations (#880)', () => {
    const destructive: McpToolDescriptor = {
      name: 'drop_table',
      title: 'Drop table',
      annotations: { destructiveHint: true, idempotentHint: true },
    };

    it('shows the display title and hint badges', () => {
      render(
        <McpInvokeForm
          tab="tools"
          tool={destructive}
          prompt={null}
          onCall={vi.fn()}
          onGet={vi.fn()}
        />
      );
      expect(screen.getByText('Drop table')).toBeInTheDocument();
      expect(screen.getByText('Destructive')).toBeInTheDocument();
      expect(screen.getByText('Safe to repeat')).toBeInTheDocument();
    });

    it('asks for confirmation before invoking a destructive tool, and cancel does not call', async () => {
      const onCall = vi.fn().mockResolvedValue(undefined);
      render(
        <McpInvokeForm
          tab="tools"
          tool={destructive}
          prompt={null}
          onCall={onCall}
          onGet={vi.fn()}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: 'Call tool' }));
      expect(onCall).not.toHaveBeenCalled();
      expect(await screen.findByText(/Call destructive tool "Drop table"\?/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(onCall).not.toHaveBeenCalled();
    });

    it('invokes after the user confirms', async () => {
      const onCall = vi.fn().mockResolvedValue(undefined);
      render(
        <McpInvokeForm
          tab="tools"
          tool={destructive}
          prompt={null}
          onCall={onCall}
          onGet={vi.fn()}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: 'Call tool' }));
      const dialog = await screen.findByRole('alertdialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Call tool' }));
      await waitFor(() =>
        expect(onCall).toHaveBeenCalledWith(destructive, {}, expect.any(AbortSignal))
      );
    });

    it('does not prompt for read-only or unannotated tools', async () => {
      const onCall = vi.fn().mockResolvedValue(undefined);
      render(
        <McpInvokeForm
          tab="tools"
          tool={{ name: 'peek', annotations: { readOnlyHint: true, destructiveHint: true } }}
          prompt={null}
          onCall={onCall}
          onGet={vi.fn()}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: 'Call tool' }));
      await waitFor(() => expect(onCall).toHaveBeenCalled());
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(screen.getByText('Read-only')).toBeInTheDocument();
    });
  });

  it('shows Cancel only while a call is in flight and aborts the signal it passed', async () => {
    let signal: AbortSignal | undefined;
    let finish: () => void = () => undefined;
    const onCall = vi.fn(
      (_tool: unknown, _args: unknown, sig: AbortSignal) =>
        new Promise<void>((resolve) => {
          signal = sig;
          finish = resolve;
        })
    );
    render(
      <McpInvokeForm
        tab="tools"
        tool={tool}
        prompt={null}
        onCall={onCall}
        onGet={vi.fn()}
        toolArguments={{ attempts: 1 }}
      />
    );
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Call tool' }));
    const cancel = await screen.findByRole('button', { name: 'Cancel' });
    expect(signal?.aborted).toBe(false);

    fireEvent.click(cancel);
    expect(signal?.aborted).toBe(true);

    await act(async () => {
      finish();
    });
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });
});

describe('McpInvokeForm schema-aware fields (M8)', () => {
  const richTool: McpToolDescriptor = {
    name: 'search',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['fast', 'deep'], default: 'deep' },
        verbose: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 10 } as never,
      },
    },
  };

  it('renders enum as a select, boolean as a switch and prefills defaults', () => {
    const onCall = vi.fn();
    render(
      <McpInvokeForm tab="tools" tool={richTool} prompt={null} onCall={onCall} onGet={vi.fn()} />
    );
    const mode = screen.getByRole('combobox', { name: 'mode' });
    expect(mode).toHaveValue('deep');
    fireEvent.change(mode, { target: { value: 'fast' } });
    fireEvent.click(screen.getByRole('switch', { name: 'verbose' }));
    expect(screen.getByRole('textbox', { name: 'limit' })).toHaveValue('10');
    fireEvent.click(screen.getByRole('button', { name: 'Call tool' }));
    expect(onCall).toHaveBeenCalledWith(
      richTool,
      { mode: 'fast', verbose: true, limit: 10 },
      expect.any(AbortSignal)
    );
  });

  it('sends $ref models as objects and optional text as typed (Pydantic / FastMCP)', () => {
    const onCall = vi.fn();
    const pydantic = {
      name: 'book',
      inputSchema: {
        type: 'object',
        $defs: {
          Guest: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
          Room: { type: 'string', enum: ['single', 'double'] },
        },
        properties: {
          guest: { $ref: '#/$defs/Guest' },
          room: { $ref: '#/$defs/Room' },
          note: { anyOf: [{ type: 'string' }, { type: 'null' }], default: null },
        },
        required: ['guest', 'room'],
      },
    } as McpToolDescriptor;
    render(
      <McpInvokeForm tab="tools" tool={pydantic} prompt={null} onCall={onCall} onGet={vi.fn()} />
    );
    fireEvent.change(screen.getByLabelText('guest'), { target: { value: '{"name":"Ada"}' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'room' }), {
      target: { value: 'double' },
    });
    fireEvent.change(screen.getByLabelText('note'), { target: { value: 'late arrival' } });
    fireEvent.click(screen.getByRole('button', { name: 'Call tool' }));
    expect(onCall).toHaveBeenCalledWith(
      pydantic,
      { guest: { name: 'Ada' }, room: 'double', note: 'late arrival' },
      expect.any(AbortSignal)
    );
  });

  it('warns that a number too large to be exact goes out rounded', () => {
    render(
      <McpInvokeForm
        tab="tools"
        tool={{
          name: 'get',
          inputSchema: { type: 'object', properties: { id: { type: 'integer' } } },
        }}
        prompt={null}
        onCall={vi.fn()}
        onGet={vi.fn()}
      />
    );
    fireEvent.change(screen.getByLabelText('id'), { target: { value: '9007199254740993' } });
    expect(screen.getByRole('note')).toHaveTextContent('goes out as 9007199254740992');
    fireEvent.click(screen.getByRole('switch', { name: 'Raw JSON' }));
    fireEvent.change(screen.getByLabelText('Arguments (JSON)'), {
      target: { value: '{"id": 9007199254740993}' },
    });
    expect(screen.getByRole('note')).toHaveTextContent('goes out as 9007199254740992');
  });

  it('enforces number minimum/maximum', () => {
    const onCall = vi.fn();
    render(
      <McpInvokeForm tab="tools" tool={richTool} prompt={null} onCall={onCall} onGet={vi.fn()} />
    );
    const limit = screen.getByRole('textbox', { name: 'limit' });
    fireEvent.change(limit, { target: { value: '99' } });
    fireEvent.click(screen.getByRole('button', { name: 'Call tool' }));
    expect(onCall).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('at most 50');
  });

  it('can switch to raw JSON arguments', () => {
    const onCall = vi.fn();
    render(
      <McpInvokeForm tab="tools" tool={richTool} prompt={null} onCall={onCall} onGet={vi.fn()} />
    );
    fireEvent.click(screen.getByRole('switch', { name: 'Raw JSON' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Arguments (JSON)' }), {
      target: { value: '{"mode":"fast","extra":[1]}' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Call tool' }));
    expect(onCall).toHaveBeenCalledWith(
      richTool,
      { mode: 'fast', extra: [1] },
      expect.any(AbortSignal)
    );
  });

  const renderSaved = (toolArguments: Record<string, unknown>) => {
    const onToolArgumentsChange = vi.fn();
    render(
      <McpInvokeForm
        tab="tools"
        tool={richTool}
        prompt={null}
        onCall={vi.fn()}
        onGet={vi.fn()}
        toolArguments={toolArguments}
        onToolArgumentsChange={onToolArgumentsChange}
      />
    );
    return onToolArgumentsChange;
  };
  const rawSwitch = () => screen.getByRole('switch', { name: 'Raw JSON' });
  const rawBox = () =>
    screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Arguments (JSON)' });

  it('sends saved arguments the schema does not declare from the form too, resolved', () => {
    const onCall = vi.fn();
    render(
      <McpInvokeForm
        tab="tools"
        tool={richTool}
        prompt={null}
        onCall={onCall}
        onGet={vi.fn()}
        getResolver={() => (text) => ({
          wire: text.replaceAll('{{who}}', 'ann'),
          display: text.replaceAll('{{who}}', '***'),
          unresolved: text.includes('{{gone}}') ? ['gone'] : [],
          usedSecret: text.includes('{{who}}'),
          secretRefs: [],
        })}
        toolArguments={{ mode: 'fast', extra: ['{{who}}', '{{gone}}'] }}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Call tool' }));
    expect(onCall).toHaveBeenCalledWith(
      richTool,
      { mode: 'fast', extra: ['ann', '{{gone}}'] },
      expect.any(AbortSignal),
      { display: { mode: 'fast', extra: ['***', '{{gone}}'] }, unresolved: ['gone'] }
    );
  });

  it('opens Raw JSON with the reason when an undeclared argument cannot be resolved', () => {
    const onCall = vi.fn();
    render(
      <McpInvokeForm
        tab="tools"
        tool={richTool}
        prompt={null}
        onCall={onCall}
        onGet={vi.fn()}
        getResolver={() => (text) => {
          const wire = text.replace('{{bad}}', '"');
          return { wire, display: wire, unresolved: [], usedSecret: false, secretRefs: [] };
        }}
        toolArguments={{ mode: 'fast', extra: '{{bad}}' }}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Call tool' }));
    expect(onCall).not.toHaveBeenCalled();
    expect(JSON.parse(rawBox().value)).toEqual({ mode: 'fast', extra: '{{bad}}' });
    expect(screen.getByRole('alert')).toHaveTextContent('Enter valid JSON');
  });

  it('shows saved arguments the schema does not declare in raw JSON', () => {
    renderSaved({ mode: 'fast', extra: [1] });
    fireEvent.click(rawSwitch());
    expect(JSON.parse(rawBox().value)).toEqual({ mode: 'fast', extra: [1] });
  });

  it('keeps raw JSON edits when a field is edited afterwards', () => {
    const onChange = renderSaved({ mode: 'fast', limit: 5 });
    fireEvent.click(rawSwitch());
    fireEvent.change(rawBox(), { target: { value: '{"mode":"deep","limit":7,"extra":true}' } });
    fireEvent.click(rawSwitch());
    fireEvent.change(screen.getByRole('textbox', { name: 'limit' }), { target: { value: '8' } });
    expect(onChange).toHaveBeenLastCalledWith({ mode: 'deep', limit: 8, extra: true });
  });

  it('stays in raw JSON when the text is invalid instead of dropping it', () => {
    renderSaved({ mode: 'fast' });
    fireEvent.click(rawSwitch());
    fireEvent.change(rawBox(), { target: { value: '{"mode": ' } });
    fireEvent.click(rawSwitch());
    expect(rawBox()).toHaveValue('{"mode": ');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter valid JSON');
  });

  it('offers raw JSON (not "no arguments") for a schema without properties', () => {
    render(
      <McpInvokeForm
        tab="tools"
        tool={{ name: 'free', inputSchema: { type: 'object', additionalProperties: true } }}
        prompt={null}
        onCall={vi.fn()}
        onGet={vi.fn()}
      />
    );
    expect(screen.queryByText('This tool takes no arguments.')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Arguments (JSON)' })).toBeInTheDocument();
  });

  it('still says "no arguments" for an explicitly empty schema', () => {
    render(
      <McpInvokeForm
        tab="tools"
        tool={{ name: 'none', inputSchema: { type: 'object', properties: {} } }}
        prompt={null}
        onCall={vi.fn()}
        onGet={vi.fn()}
      />
    );
    expect(screen.getByText('This tool takes no arguments.')).toBeInTheDocument();
  });
});

describe('McpInvokeForm {{var}} resolution (#890)', () => {
  const scope = {
    values: { n: '3', name: 'say "hi"', token: 's3cr3t', topic: 'weather' },
    secretNames: new Set(['token']),
    handleNames: new Set<string>(),
  };
  const getResolver = () => mcpResolverForScope(scope);
  const typedTool: McpToolDescriptor = {
    name: 'typed',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer' },
        label: { type: 'string' },
        key: { type: 'string' },
        filter: { type: 'object' },
      },
    },
  };

  it('resolves field values before parsing, so {{n}} in a number field stays a number', async () => {
    const onCall = vi.fn();
    render(
      <McpInvokeForm
        tab="tools"
        tool={typedTool}
        prompt={null}
        onCall={onCall}
        onGet={vi.fn()}
        getResolver={getResolver}
      />
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'limit' }), {
      target: { value: '{{n}}' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'label' }), {
      target: { value: 'for {{topic}} {{missing}}' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'key' }), {
      target: { value: '{{token}}' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'filter' }), {
      target: { value: '{"q":"{{name}}","max":{{n}}}' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Call tool' }));
    await waitFor(() => expect(onCall).toHaveBeenCalled());
    expect(onCall).toHaveBeenCalledWith(
      typedTool,
      {
        limit: 3,
        label: 'for weather {{missing}}',
        key: 's3cr3t',
        filter: { q: 'say "hi"', max: 3 },
      },
      expect.any(AbortSignal),
      {
        display: {
          limit: 3,
          label: 'for weather {{missing}}',
          key: '••••••',
          filter: { q: 'say "hi"', max: 3 },
        },
        unresolved: ['missing'],
      }
    );
  });

  it('names unresolved tokens when a typed field cannot parse', () => {
    const onCall = vi.fn();
    render(
      <McpInvokeForm
        tab="tools"
        tool={typedTool}
        prompt={null}
        onCall={onCall}
        onGet={vi.fn()}
        getResolver={getResolver}
      />
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'limit' }), {
      target: { value: '{{count}}' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Call tool' }));
    expect(onCall).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('{{count}}');
  });

  it('resolves raw JSON arguments JSON-aware and masks secrets in the logged copy', async () => {
    const onCall = vi.fn();
    const rawTool: McpToolDescriptor = { name: 'raw' };
    render(
      <McpInvokeForm
        tab="tools"
        tool={rawTool}
        prompt={null}
        onCall={onCall}
        onGet={vi.fn()}
        getResolver={getResolver}
      />
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Arguments (JSON)' }), {
      target: { value: '{"n":{{n}},"name":"{{name}}","key":"{{token}}"}' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Call tool' }));
    await waitFor(() => expect(onCall).toHaveBeenCalled());
    expect(onCall).toHaveBeenCalledWith(
      rawTool,
      { n: 3, name: 'say "hi"', key: 's3cr3t' },
      expect.any(AbortSignal),
      { display: { n: 3, name: 'say "hi"', key: '••••••' }, unresolved: [] }
    );
  });

  it('sends prompt arguments as typed without a resolver, starting from the saved ones', async () => {
    const onGet = vi.fn().mockResolvedValue(undefined);
    const form = (name: string, extra = {}) => (
      <McpInvokeForm
        tab="prompts"
        tool={null}
        prompt={{ name, ...extra }}
        promptArguments={{ who: 'Ada' }}
        onCall={vi.fn()}
        onGet={onGet}
      />
    );
    const greet = {
      description: 'Says hello',
      arguments: [{ name: 'who', description: 'The guest', required: true }],
    };
    const { rerender } = render(form('greet', greet));
    for (const text of ['Says hello', 'required']) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('button', { name: 'About who' }));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('The guest');
    expect(screen.getByLabelText('who')).toHaveValue('Ada');
    fireEvent.change(screen.getByLabelText('who'), { target: { value: '{{raw}}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Get prompt' }));
    await waitFor(() => expect(onGet).toHaveBeenCalledTimes(1));
    expect(onGet.mock.calls[0]).toEqual([
      expect.objectContaining({ name: 'greet' }),
      { who: '{{raw}}' },
      expect.any(AbortSignal),
    ]);

    rerender(form('ping'));
    expect(screen.getByText('This prompt takes no arguments.')).toBeInTheDocument();
  });

  it.each([
    ['resources', 'Choose a resource to read'],
    ['log', 'Choose a tool or prompt'],
    ['tools', 'Choose a tool or prompt'],
    ['prompts', 'Choose a tool or prompt'],
  ] as const)('says what to do on the empty %s tab', (tab, hint) => {
    render(<McpInvokeForm tab={tab} tool={null} prompt={null} onCall={vi.fn()} onGet={vi.fn()} />);
    expect(screen.getByText(hint)).toBeInTheDocument();
  });

  it('points at the next step while there is no session, or no list on screen', () => {
    const form = (props: { connected?: boolean; listOpen?: boolean; tab?: McpInvokeTab }) => (
      <McpInvokeForm
        tab="tools"
        tool={null}
        prompt={null}
        onCall={vi.fn()}
        onGet={vi.fn()}
        {...props}
      />
    );
    const { rerender } = render(form({ connected: false }));
    expect(screen.getByText('Connect to a server to list its tools')).toBeInTheDocument();
    for (const tab of ['resources', 'prompts'] as const) {
      rerender(form({ connected: false, tab }));
      expect(screen.getByText(`Connect to a server to list its ${tab}`)).toBeInTheDocument();
    }
    rerender(form({ listOpen: false }));
    expect(screen.getByText('Show the list to choose a tool or prompt')).toBeInTheDocument();
  });

  it('cannot call a saved tool before there is a session', () => {
    render(
      <McpInvokeForm
        tab="tools"
        tool={tool}
        prompt={null}
        onCall={vi.fn()}
        onGet={vi.fn()}
        connected={false}
      />
    );
    expect(screen.getByRole('button', { name: 'Call tool' })).toBeDisabled();
  });

  it('resolves prompt arguments and passes the masked copy', async () => {
    const onGet = vi.fn();
    render(
      <McpInvokeForm
        tab="prompts"
        tool={null}
        prompt={{ name: 'greet', arguments: [{ name: 'who' }, { name: 'secret' }] }}
        onCall={vi.fn()}
        onGet={onGet}
        getResolver={getResolver}
      />
    );
    fireEvent.change(screen.getByLabelText('who'), { target: { value: '{{topic}}' } });
    fireEvent.change(screen.getByLabelText('secret'), { target: { value: '{{token}}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Get prompt' }));
    await waitFor(() => expect(onGet).toHaveBeenCalled());
    expect(onGet).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'greet' }),
      { who: 'weather', secret: 's3cr3t' },
      expect.any(AbortSignal),
      { display: { who: 'weather', secret: '••••••' }, unresolved: [] }
    );
  });
});
