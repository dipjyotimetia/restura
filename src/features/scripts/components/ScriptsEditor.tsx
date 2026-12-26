'use client';

import { hasResponseVariables } from '@shared/scripts/response-variable-rows';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { CodeEditorSkeleton } from '@/components/shared/CodeEditorSkeleton';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Segmented } from '@/components/ui/spatial';
import { AiActionButton } from '@/features/ai/components/AiActionButton';
import { PRE_REQUEST_TEMPLATE, TEST_SCRIPT_TEMPLATE } from '@/features/scripts/lib/scriptTemplates';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import { cn } from '@/lib/shared/utils';
import type { ResponseVariable } from '@/types';
import { ResponseVariablesEditor } from './ResponseVariablesEditor';

const CodeEditor = lazyComponent(
  () => import('@/components/shared/CodeEditor'),
  <CodeEditorSkeleton className="h-[350px]" />
);

interface ScriptsEditorProps {
  preRequestScript: string;
  testScript: string;
  onPreRequestScriptChange: (script: string) => void;
  onTestScriptChange: (script: string) => void;
  /** Variables set from the response. Omit where the protocol does not support them. */
  responseVariables?: ResponseVariable[] | undefined;
  onResponseVariablesChange?: (rows: ResponseVariable[]) => void;
  /** Grow the editor to the height of the parent instead of a fixed 350px. */
  fill?: boolean;
}

type ScriptTab = 'pre-request' | 'test' | 'variables';

const PRE_REQUEST_API: ReadonlyArray<{ code: string; desc: string }> = [
  { code: 'rs.variables.get("key")', desc: 'Read a variable' },
  { code: 'rs.variables.set("key", value)', desc: 'Set a variable for this request' },
  { code: 'rs.environment.set("key", value)', desc: 'Save to the active environment' },
  { code: 'rs.request.url', desc: 'Current request URL' },
  { code: 'rs.request.headers.upsert({ key, value })', desc: 'Add or replace a header' },
];

const TEST_API: ReadonlyArray<{ code: string; desc: string }> = [
  { code: 'rs.test("name", () => {...})', desc: 'Define a test case' },
  { code: 'rs.expect(value).to.equal(x)', desc: 'Assertion' },
  { code: 'rs.response.code', desc: 'HTTP status code' },
  { code: 'rs.response.to.have.status(200)', desc: 'Assert the status code' },
  { code: 'rs.response.json()', desc: 'Parse JSON body' },
  { code: 'rs.response.responseTime', desc: 'Response time (ms)' },
];

/** A segment with a mark when it holds something. */
function SegmentLabel({
  text,
  mark,
  markLabel,
}: {
  text: string;
  mark: boolean;
  markLabel: string;
}) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {text}
      {mark && (
        <span
          role="img"
          className="size-1.5 rounded-full bg-current opacity-70"
          aria-label={markLabel}
        />
      )}
    </span>
  );
}

export default function ScriptsEditor({
  preRequestScript,
  testScript,
  onPreRequestScriptChange,
  onTestScriptChange,
  responseVariables = [],
  onResponseVariablesChange,
  fill = false,
}: ScriptsEditorProps) {
  const [activeTab, setActiveTab] = useState<ScriptTab>('pre-request');

  const isPre = activeTab === 'pre-request';
  const script = isPre ? preRequestScript : testScript;
  const setScript = isPre ? onPreRequestScriptChange : onTestScriptChange;
  const apiRef = isPre ? PRE_REQUEST_API : TEST_API;

  const handleInsertTemplate = () => {
    setScript(isPre ? PRE_REQUEST_TEMPLATE : TEST_SCRIPT_TEMPLATE);
  };

  const handleClearScript = () => {
    setScript('');
  };

  return (
    <div className={cn('flex flex-col gap-3', fill && 'h-full')}>
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <Segmented<ScriptTab>
          options={[
            {
              value: 'pre-request',
              label: (
                <SegmentLabel
                  text="Pre-request"
                  mark={preRequestScript !== ''}
                  markLabel="has script"
                />
              ),
            },
            {
              value: 'test',
              label: <SegmentLabel text="Test" mark={testScript !== ''} markLabel="has script" />,
            },
            ...(onResponseVariablesChange
              ? [
                  {
                    value: 'variables' as const,
                    label: (
                      <SegmentLabel
                        text="Response variables"
                        mark={hasResponseVariables({ responseVariables })}
                        markLabel="has variables"
                      />
                    ),
                  },
                ]
              : []),
          ]}
          value={activeTab}
          onChange={setActiveTab}
          size="md"
          ariaLabel="Script type"
        />

        {activeTab !== 'variables' && (
          <div className="ml-auto flex items-center gap-1.5">
            {/* First, so the others stay in place when it comes and goes. */}
            {script && (
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={handleClearScript}
                aria-label="Clear script"
                title="Clear script"
              >
                <Trash2 />
              </Button>
            )}
            {activeTab === 'test' && <AiActionButton action="generate-tests" showLabel />}
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="ghost" size="sm">
                  API reference
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-auto max-w-[min(560px,calc(100vw-16px))]">
                <ul className="space-y-2 text-sp-12">
                  {apiRef.map((row) => (
                    <li key={row.code}>
                      <code className="font-mono text-sp-text">{row.code}</code>
                      <div className="text-sp-muted">{row.desc}</div>
                    </li>
                  ))}
                </ul>
              </PopoverContent>
            </Popover>
            <Button variant="ghost" size="sm" onClick={handleInsertTemplate}>
              Insert template
            </Button>
          </div>
        )}
      </div>

      {activeTab === 'variables' && onResponseVariablesChange ? (
        <ResponseVariablesEditor rows={responseVariables} onChange={onResponseVariablesChange} />
      ) : (
        <div
          className={cn(
            'rounded-sp-card bg-sp-code overflow-hidden',
            fill && 'flex-1 min-h-[240px]'
          )}
        >
          <CodeEditor
            frameless
            value={script}
            onChange={setScript}
            language="javascript"
            height={fill ? '100%' : '350px'}
            onEditorMount={() =>
              void import('@/features/scripts/lib/scriptApiTypes').then((m) =>
                m.registerScriptIntellisense()
              )
            }
          />
        </div>
      )}
    </div>
  );
}
