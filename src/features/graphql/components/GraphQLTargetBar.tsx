import { Code2, PanelLeft, Plug, PlugZap, Send } from 'lucide-react';
import type * as React from 'react';
import { TargetBarIconButton } from '@/components/shared/TargetBarIconButton';
import { UnresolvedVariablesChip } from '@/components/shared/UnresolvedVariablesChip';
import { VariableUrlInput } from '@/components/shared/VariableUrlInput';
import { Floater, ProtoChip } from '@/components/ui/spatial';
import { PrimaryAction } from '@/components/ui/spatial/PrimaryAction';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { modLabel } from '@/lib/shared/shortcuts';
import { cn } from '@/lib/shared/utils';

export interface GraphQLTargetBarProps {
  url: string;
  onUrlChange: (url: string) => void;
  /** The HTTP-method / transport toggle (GraphQLMethodToggle). */
  methodToggle: React.ReactNode;
  unresolvedVariables: ReadonlyArray<string>;
  showSchema: boolean;
  onToggleSchema: () => void;
  onCode: () => void;
  /** Verb from the selected operation ("Run query", "Run mutation", "Subscribe"). */
  runLabel: string;
  operationType: string | null | undefined;
  /** Tooltip on the primary action (HTTP method or subscription transport). */
  actionTitle: string;
  isSubscription: boolean;
  isSubscribed: boolean;
  isLoading: boolean;
  onSend: () => void;
  onCancel: () => void;
  onSubscribe: () => void;
  onUnsubscribe: () => void;
}

/**
 * GraphQL target bar: ProtoChip › method toggle › endpoint › unresolved chip ›
 * Schema toggle › code › PrimaryAction (Run / Cancel, or Subscribe / Unsubscribe),
 * in the same pill Floater as every other protocol.
 */
export function GraphQLTargetBar({
  url,
  onUrlChange,
  methodToggle,
  unresolvedVariables,
  showSchema,
  onToggleSchema,
  onCode,
  runLabel,
  operationType,
  actionTitle,
  isSubscription,
  isSubscribed,
  isLoading,
  onSend,
  onCancel,
  onSubscribe,
  onUnsubscribe,
}: GraphQLTargetBarProps) {
  return (
    <Floater
      radius="pill"
      elevation="float"
      className="sp-target-bar flex items-center gap-2 px-3 h-12 min-w-0 bg-sp-surface shrink-0"
    >
      <ProtoChip protocol="GraphQL" />
      {methodToggle}
      <span className="text-sp-dim font-mono text-sp-13 select-none shrink-0" aria-hidden="true">
        ›
      </span>
      <VariableUrlInput
        value={url}
        onValueChange={onUrlChange}
        variableScope="connection"
        placeholder={ECHO_URLS.graphql}
        aria-label="GraphQL endpoint URL"
        className="sp-target-url flex-1 h-7"
        textClassName="px-1.5 text-sp-13"
      />
      <UnresolvedVariablesChip names={unresolvedVariables} />
      <button
        type="button"
        onClick={onToggleSchema}
        aria-pressed={showSchema}
        title={showSchema ? 'Hide schema' : 'Browse schema'}
        className={cn(
          'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-sp-btn text-sp-12 font-medium shrink-0 transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent/40',
          showSchema
            ? 'bg-sp-active text-sp-text'
            : 'text-sp-muted hover:text-sp-text hover:bg-sp-hover'
        )}
      >
        <PanelLeft className="h-3.5 w-3.5" aria-hidden="true" />
        Schema
      </button>
      <TargetBarIconButton
        onClick={onCode}
        label="Generate code"
        title="Export this operation as cURL / JavaScript / Python"
        icon={<Code2 className="h-3.5 w-3.5" aria-hidden="true" />}
      />
      <span className="contents" title={actionTitle}>
        {isSubscription ? (
          <PrimaryAction
            state={isSubscribed ? 'live' : 'idle'}
            label={runLabel}
            icon={<Plug className="h-3.5 w-3.5" aria-hidden="true" />}
            onAction={onSubscribe}
            onDisconnect={onUnsubscribe}
            liveLabel="Unsubscribe"
            liveIcon={<PlugZap className="h-3.5 w-3.5" aria-hidden="true" />}
            disabled={!url}
          />
        ) : (
          <PrimaryAction
            state={isLoading ? 'busy' : 'idle'}
            label={runLabel}
            icon={<Send className="h-3.5 w-3.5" aria-hidden="true" />}
            shortcut={modLabel('↵')}
            onAction={onSend}
            onCancel={onCancel}
            disabled={!url}
            ariaLabel={{
              idle: `Send GraphQL ${operationType === 'mutation' ? 'mutation' : 'query'}`,
              busy: 'Cancel GraphQL query',
            }}
          />
        )}
      </span>
    </Floater>
  );
}
