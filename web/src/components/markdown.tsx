import { memo, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * 渲染模型输出的 Markdown。
 *
 * 只启用 GFM（表格、删除线、任务列表、自动链接），不启用原始 HTML——
 * react-markdown 默认丢弃 HTML 节点，模型输出里的 `<script>` 不会被解释，
 * 因此这里不需要额外的清洗器。
 *
 * 组件映射全部走语义 token（`bg-card`、`text-muted-foreground` 等），
 * 深浅色与工作/休闲模式由 `index.css` 决定，这里不写死颜色。
 */
export const Markdown = memo(function Markdown({
  content,
  className,
}: {
  content: string;
  className?: string;
}) {
  return (
    <div className={cn("md-body break-words text-[14px] leading-6", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
          h1: ({ children }) => (
            <h1 className="mt-4 mb-2 text-[18px] font-semibold tracking-tight first:mt-0">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="mt-4 mb-2 text-[16px] font-semibold tracking-tight first:mt-0">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="mt-3 mb-1.5 text-[15px] font-semibold first:mt-0">{children}</h3>
          ),
          h4: ({ children }) => (
            <h4 className="mt-3 mb-1.5 text-[14px] font-semibold first:mt-0">{children}</h4>
          ),
          ul: ({ children }) => (
            <ul className="my-2 list-disc space-y-1 pl-5 marker:text-muted-foreground">
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol className="my-2 list-decimal space-y-1 pl-5 marker:text-muted-foreground">
              {children}
            </ol>
          ),
          li: ({ children }) => <li className="pl-0.5">{children}</li>,
          blockquote: ({ children }) => (
            <blockquote className="my-2 border-l-2 border-border pl-3 text-muted-foreground">
              {children}
            </blockquote>
          ),
          hr: () => <hr className="my-4 border-border" />,
          a: ({ children, href }) => (
            <a
              className="text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary"
              href={href}
              rel="noreferrer noopener"
              target="_blank"
            >
              {children}
            </a>
          ),
          strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
          em: ({ children }) => <em className="italic">{children}</em>,
          del: ({ children }) => <del className="text-muted-foreground line-through">{children}</del>,
          table: ({ children }) => (
            <div className="my-3 overflow-x-auto rounded-lg border border-border">
              <table className="w-full border-collapse text-[13px]">{children}</table>
            </div>
          ),
          thead: ({ children }) => <thead className="bg-secondary/60">{children}</thead>,
          th: ({ children }) => (
            <th className="border-b border-border px-3 py-1.5 text-left font-medium">{children}</th>
          ),
          td: ({ children }) => (
            <td className="border-b border-border/60 px-3 py-1.5 align-top">{children}</td>
          ),
          // 代码块的内容由 `code` 组件统一渲染，避免 <pre> 与自定义外壳嵌套两层。
          pre: ({ children }) => <>{children}</>,
          code: Code,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});

/**
 * 行内代码与代码块。
 *
 * react-markdown 对围栏代码块会附带 `language-xxx` 类名并以换行结尾；
 * 两者都没有时按行内代码渲染。
 */
function Code({ className, children }: { className?: string; children?: ReactNode }) {
  const text = toText(children);
  const language = /language-([\w+#.-]+)/.exec(className ?? "")?.[1];
  const isBlock = Boolean(language) || text.includes("\n");

  if (!isBlock) {
    return (
      <code className="rounded bg-secondary px-1 py-0.5 font-mono text-[13px] text-foreground">
        {children}
      </code>
    );
  }

  return <CodeBlock code={text.replace(/\n$/, "")} language={language} />;
}

/** 带语言标签和复制按钮的代码块。 */
function CodeBlock({ code, language }: { code: string; language?: string | undefined }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // 剪贴板不可用（例如非安全上下文）时保持静默，代码本身仍可手动选中。
    }
  }

  return (
    <div className="my-3 overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex items-center justify-between gap-3 border-b border-border bg-secondary/50 px-3 py-1.5">
        <span className="font-mono text-[12px] tracking-wide text-muted-foreground">
          {language ?? "code"}
        </span>
        <button
          className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[12px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          onClick={() => void copy()}
          type="button"
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <pre className="overflow-x-auto px-3 py-2.5">
        <code className="font-mono text-[12.5px] leading-5">{code}</code>
      </pre>
    </div>
  );
}

/** 把 react-markdown 交给 `code` 的 children 还原成纯文本。 */
function toText(children: ReactNode): string {
  if (typeof children === "string") return children;
  if (typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(toText).join("");
  return "";
}
