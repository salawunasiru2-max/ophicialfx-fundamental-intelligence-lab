import { Component, type ErrorInfo, type ReactNode } from 'react';

export interface LazyLoadErrorBoundaryProps {
  children: ReactNode;
  fallbackTitle?: string;
  onReset?: () => void;
}

interface LazyLoadErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

/**
 * Lightweight ErrorBoundary wrapping lazy-loaded workspace views so chunk load
 * or render failures fail gracefully without crashing the entire app shell.
 */
export class LazyLoadErrorBoundary extends Component<
  LazyLoadErrorBoundaryProps,
  LazyLoadErrorBoundaryState
> {
  constructor(props: LazyLoadErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: null };
  }

  static getDerivedStateFromError(error: unknown): LazyLoadErrorBoundaryState {
    const message =
      error instanceof Error && error.message.trim().length > 0
        ? error.message
        : 'Unable to load this workspace section.';
    return { hasError: true, errorMessage: message };
  }

  componentDidCatch(_error: unknown, _info: ErrorInfo): void {
    // Intentionally silent: no telemetry, network logging, or storage writes.
  }

  private handleRetry = () => {
    this.setState({ hasError: false, errorMessage: null });
    this.props.onReset?.();
  };

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="space-y-3 rounded-lg border border-red-500/40 bg-[#101216] p-6 text-[#F2F3F5]"
        >
          <h2 className="font-display text-lg font-semibold text-red-300">
            {this.props.fallbackTitle ?? 'Failed to load workspace section'}
          </h2>
          <p className="text-sm text-[#8B929E]">
            {this.state.errorMessage ??
              'Check your connection or try loading the view again.'}
          </p>
          <button
            type="button"
            onClick={this.handleRetry}
            className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-[#D4AF68]/60 bg-[#22262D] px-4 text-sm font-medium text-[#D4AF68] transition-colors hover:bg-[#D4AF68]/10 focus-visible:outline-2 focus-visible:outline-[#D4AF68]"
          >
            Try Again
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
