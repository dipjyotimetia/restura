'use client';

import { hasResponseVariables } from '@shared/scripts/response-variable-rows';
import { ChevronDown, Code2, FileText, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { CodeEditorSkeleton } from '@/components/shared/CodeEditorSkeleton';
import { Button } from '@/components/ui/button';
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
  const [refOpen, setRefOpen] = useState(false);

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
                <span className="inline-flex items-center gap-1.5">
                  Pre-request
                  {preRequestScript && (
                    <span
                      role="img"
                      className="h-1.5 w-1.5 rounded-full bg-warning"
                      aria-label="has script"
                    />
                  )}
                </span>
              ),
            },
            {
              value: 'test',
              label: (
                <span className="inline-flex items-center gap-1.5">
                  Test
                  {testScript && (
                    <span
                      role="img"
                      className="h-1.5 w-1.5 rounded-full bg-warning"
                      aria-label="has script"
                    />
                  )}
                </span>
              ),
            },
            ...(onResponseVariablesChange
              ? [
                  {
                    value: 'variables' as const,
                    label: (
                      <span className="inline-flex items-center gap-1.5">
                        Response variables
                        {hasResponseVariables({ responseVariables }) && (
                          <span
                            role="img"
                            className="h-1.5 w-1.5 rounded-full bg-warning"
                            aria-label="has variables"
                          />
                        )}
                      </span>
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
          <div className="flex items-center gap-1.5">
            {activeTab === 'test' && <AiActionButton action="generate-tests" showLabel />}
            <Button
              variant="outline"
              size="sm"
              onClick={handleInsertTemplate}
              className="h-7 text-xs"
            >
              <FileText className="mr-1.5 h-3 w-3" />
              Insert template
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleClearScript}
              disabled={!script}
              className="h-7 text-xs text-muted-foreground hover:text-destructive disabled:opacity-50"
            >
              <RotateCcw className="mr-1.5 h-3 w-3" />
              Clear
            </Button>
          </div>
        )}
      </div>

      {activeTab === 'variables' && onResponseVariablesChange ? (
        <ResponseVariablesEditor rows={responseVariables} onChange={onResponseVariablesChange} />
      ) : (
        <>
          <div className="shrink-0 rounded-sp-card border border-sp-line bg-sp-surface overflow-hidden">
            <button
              type="button"
              onClick={() => setRefOpen((v) => !v)}
              aria-expanded={refOpen}
              className="w-full flex items-center justify-between gap-2 px-3 py-2 text-sp-12 text-sp-muted hover:text-sp-text hover:bg-sp-hover transition-colors"
            >
              <span className="inline-flex items-center gap-2">
                <Code2 size={13} />
                <span className="font-medium">{isPre ? 'Pre-request' : 'Test'} API reference</span>
                <span className="text-sp-dim text-sp-11">· {apiRef.length} snippets</span>
              </span>
              <ChevronDown
                size={14}
                className={cn('transition-transform', refOpen && 'rotate-180')}
              />
            </button>
            {refOpen && (
              <ul className="border-t border-sp-line divide-y divide-sp-line">
                {apiRef.map((row) => (
                  <li
                    key={row.code}
                    className="flex items-center justify-between gap-3 px-3 py-1.5 text-sp-11"
                  >
                    <code className="font-mono text-sp-text bg-sp-hover px-1.5 py-0.5 rounded-sp-chip">
                      {row.code}
                    </code>
                    <span className="text-sp-dim text-right">{row.desc}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div
            className={cn(
              'rounded-sp-card border border-sp-line bg-sp-code overflow-hidden',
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
        </>
      )}
    </div>
  );
}
