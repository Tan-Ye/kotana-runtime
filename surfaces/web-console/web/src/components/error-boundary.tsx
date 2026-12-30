import { Component, type ErrorInfo, type ReactNode } from "react";

interface ErrorBoundaryProps {
  readonly children: ReactNode;
}

interface ErrorBoundaryState {
  readonly error: Error | null;
  readonly componentStack: string;
  readonly copied: boolean;
  readonly copyError: string | null;
}

/**
 * 全局渲染错误边界。
 *
 * 捕获子树中未处理的异常，避免 WebView 直接白屏并展示可复制的报错细节。
 */
export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  override state: ErrorBoundaryState = {
    error: null,
    componentStack: "",
    copied: false,
    copyError: null,
  };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      error,
      copied: false,
      copyError: null,
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    this.setState({
      error,
      componentStack: info.componentStack ?? "",
    });
  }

  private buildReportText(): string {
    const { error, componentStack } = this.state;
    const message = error ? `${error.name}: ${error.message}` : "未知错误";
    const stack = error?.stack ?? "";
    const sections = [message];
    if (stack) sections.push(stack);
    if (componentStack.trim()) {
      sections.push(`组件调用栈:${componentStack}`);
    }
    return sections.join("\n\n");
  }

  private handleReload = (): void => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  private handleCopy = async (): Promise<void> => {
    const text = this.buildReportText();
    try {
      if (typeof navigator === "undefined" || !navigator.clipboard) {
        throw new Error("剪贴板不可用");
      }
      await navigator.clipboard.writeText(text);
      this.setState({ copied: true, copyError: null });
    } catch {
      this.setState({
        copied: false,
        copyError: "复制失败，请手动选中下方文本复制。",
      });
    }
  };

  override render(): ReactNode {
    const { error, componentStack, copied, copyError } = this.state;
    if (error === null) {
      return this.props.children;
    }

    const reportText = this.buildReportText();

    return (
      <div
        className="flex min-h-screen w-full items-center justify-center bg-background p-6 text-foreground"
        role="alert"
      >
        <div
          className="w-full max-w-2xl rounded-xl border border-border p-6 shadow-sm"
          style={{ background: "var(--k-frame-bg, var(--background))" }}
        >
          <h1 className="text-lg font-semibold text-foreground">
            页面出现异常
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            主界面在渲染时遇到未捕获的错误，已停在安全画面。你可以复制下方报错信息用于排查，或点击重新加载。
          </p>

          <div className="mt-4 rounded-lg border border-border bg-muted/40 p-3 text-sm font-medium text-destructive">
            {error.name}: {error.message || "未知错误"}
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={this.handleReload}
              className="rounded-lg border border-border bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              重新加载
            </button>
            <button
              type="button"
              onClick={() => void this.handleCopy()}
              className="rounded-lg border border-border bg-background px-4 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-muted/60"
            >
              {copied ? "已复制" : "复制报错"}
            </button>
            {copyError && (
              <span className="text-xs text-muted-foreground">{copyError}</span>
            )}
          </div>

          <details className="mt-4" open={componentStack.length > 0}>
            <summary className="cursor-pointer select-none text-xs text-muted-foreground hover:text-foreground">
              查看详细堆栈
            </summary>
            <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/30 p-3 font-mono text-xs text-foreground">
              {reportText}
            </pre>
          </details>
        </div>
      </div>
    );
  }
}
