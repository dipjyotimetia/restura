'use client';

import { AlertTriangle, RefreshCw, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { Component, createContext, useContext } from 'react';
import { Button } from '@/components/ui/button';
import { recordRuntimeError } from '@/lib/shared/bug-report';
import { isElectron } from '@/lib/shared/platform';
import { reportError } from '@/lib/shared/telemetry';

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
  onError?: (error: Error, errorInfo: React.ErrorInfo) => void;
  /**
   * When set, the default fallback offers "Close this tab" — the way out of a
   * request tab whose workspace keeps crashing (Try again would re-crash).
   */
  onCloseTab?: () => void;
  /** Changing this clears a caught error (e.g. pass the active tab id). */
  resetKey?: string | number | null;
}

interface State {
  hasError: boolean;
  error?: Error;
  errorInfo?: React.ErrorInfo;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  override componentDidUpdate(prevProps: Props): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.handleReset();
    }
  }

  override componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    console.error('ErrorBoundary caught an error:', error, errorInfo);
    recordRuntimeError({
      message: error.message,
      ...(error.stack ? { stack: error.stack } : {}),
      source: 'error-boundary',
    });
    this.setState({ errorInfo });

    this.props.onError?.(error, errorInfo);

    // Opt-out telemetry (on by default, gated on settings.telemetry.errorsEnabled).
    reportError({
      message: error.message,
      ...(error.stack !== undefined ? { stack: error.stack } : {}),
      source: 'error-boundary',
      ...(errorInfo.componentStack ? { componentStack: errorInfo.componentStack } : {}),
    });

    // On Electron, reportError() exits early (file:// protocol, no Worker).
    // componentDidCatch *swallows* the error, so it never reaches Sentry's
    // default uncaught-exception handler — forward it explicitly.
    if (isElectron()) {
      void import('@sentry/electron/renderer').then((Sentry) =>
        Sentry.captureException(error, {
          contexts: { react: { componentStack: errorInfo.componentStack ?? '' } },
        })
      );
    }
  }

  handleReset = (): void => {
    this.setState({ hasError: false });
  };

  override render(): ReactNode {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      return (
        <div className="flex min-h-full flex-1 flex-col items-center justify-center p-4">
          <div className="sp-floater w-full max-w-md space-y-5 rounded-sp-window p-8 text-center">
            <div className="flex justify-center">
              <div className="rounded-sp-panel bg-danger/10 p-3">
                <AlertTriangle className="size-6 text-danger" />
              </div>
            </div>

            <div className="space-y-1.5">
              <h2 className="text-sp-16 font-semibold">Something went wrong</h2>
              <p className="text-sp-13 text-sp-muted">
                An unexpected error occurred. Please try again or refresh the page.
              </p>
            </div>

            {process.env.NODE_ENV === 'development' && this.state.error && (
              <div className="rounded-sp-card bg-sp-surface-lo p-3 text-left">
                <p className="mb-2 break-words font-mono text-sp-12 font-semibold text-danger">
                  {this.state.error.name}: {this.state.error.message}
                </p>
                {this.state.errorInfo && (
                  <pre className="max-h-40 overflow-auto text-sp-11 text-sp-muted">
                    {this.state.errorInfo.componentStack}
                  </pre>
                )}
              </div>
            )}

            <div className="flex justify-center gap-2">
              <Button onClick={this.handleReset} variant="default">
                <RefreshCw className="size-4" />
                Try Again
              </Button>
              {this.props.onCloseTab ? (
                <Button onClick={this.props.onCloseTab} variant="outline">
                  <X className="size-4" />
                  Close this tab
                </Button>
              ) : (
                <Button onClick={() => window.location.reload()} variant="outline">
                  Reload Page
                </Button>
              )}
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

/**
 * Per-tab reset scope for nested `withErrorBoundary` boundaries. A workspace
 * component keeps its instance across same-mode tab switches, so without this
 * an inner boundary's caught error would stick to every tab of that mode.
 * Provided by the request workspace (see RequestWorkspace's TabErrorBoundary).
 */
export interface TabErrorScope {
  resetKey: string | number | null;
  onCloseTab?: () => void;
}
export const TabErrorScopeContext = createContext<TabErrorScope | null>(null);

// HOC for wrapping components with error boundary
export function withErrorBoundary<P extends object>(
  WrappedComponent: React.ComponentType<P>,
  fallback?: ReactNode
) {
  const displayName = WrappedComponent.displayName || WrappedComponent.name || 'Component';

  const ComponentWithErrorBoundary = (props: P) => {
    const scope = useContext(TabErrorScopeContext);
    return (
      <ErrorBoundary
        fallback={fallback}
        {...(scope ? { resetKey: scope.resetKey, onCloseTab: scope.onCloseTab } : {})}
      >
        <WrappedComponent {...props} />
      </ErrorBoundary>
    );
  };

  ComponentWithErrorBoundary.displayName = `withErrorBoundary(${displayName})`;

  return ComponentWithErrorBoundary;
}
