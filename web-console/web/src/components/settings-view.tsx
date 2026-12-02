import { useEffect, useMemo, useState } from "react";
import { Loader2, Play, Power, QrCode, RefreshCw, Save, Square } from "lucide-react";
import {
  createLauncherTransport,
  type LauncherStatus,
  type QqBindStatus,
} from "@/lib/launcher-transport";

/** Provider 下拉选项。 */
const PROVIDERS: readonly { readonly value: string; readonly label: string }[] = [
  { value: "deepseek", label: "DeepSeek" },
  { value: "openai", label: "OpenAI 兼容" },
];

/** 表单字段。 */
interface SettingsForm {
  provider: string;
  model: string;
  baseUrl: string;
  apiKey: string;
}

const EMPTY_FORM: SettingsForm = {
  provider: "deepseek",
  model: "",
  baseUrl: "",
  apiKey: "",
};

/**
 * 设置中心。
 *
 * 这是值班台唯一的可写页面：通过启动器控制面保存 Provider、API Key，
 * 启停 Runtime 和绑定 QQ；业务数据页面仍然只读。
 */
export function SettingsView() {
  const launcher = useMemo(() => createLauncherTransport(), []);
  const [status, setStatus] = useState<LauncherStatus | null>(null);
  const [form, setForm] = useState<SettingsForm>(EMPTY_FORM);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [qq, setQq] = useState<QqBindStatus>({ state: "idle" });

  /** 读取状态并同步表单；已输入的 API Key 不覆盖。 */
  function applyStatus(next: LauncherStatus): void {
    setStatus(next);
    setForm((current) => ({
      provider: next.settings.provider,
      model: next.settings.model,
      baseUrl: next.settings.baseUrl,
      apiKey: current.apiKey,
    }));
  }

  async function refresh(): Promise<void> {
    try {
      applyStatus(await launcher.status());
      setError(null);
    } catch (cause) {
      setError(describeError(cause));
    }
  }

  useEffect(() => {
    let active = true;
    launcher
      .status()
      .then((next) => {
        if (!active) return;
        applyStatus(next);
      })
      .catch((cause) => {
        if (active) setError(describeError(cause));
      });

    return () => {
      active = false;
    };
    // launcher 在组件生命周期内稳定，只需在挂载时读取一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (qq.state !== "waiting" && qq.state !== "qr") return;

    const timer = window.setInterval(() => {
      launcher
        .qqStatus()
        .then((next) => {
          setQq(next);
          if (next.state === "connected") {
            setNotice("QQ 已绑定。");
            void refresh();
          }
          if (next.state === "failed") {
            setError(next.error);
          }
        })
        .catch(() => {
          // 单次轮询失败不打断，下一次继续。
        });
    }, 1_500);

    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qq.state]);

  /** 串行执行一个启动器操作。 */
  async function run(
    label: string,
    action: () => Promise<LauncherStatus>,
    message?: string,
  ): Promise<void> {
    setBusy(label);
    setError(null);
    setNotice(null);

    try {
      applyStatus(await action());
      if (message) setNotice(message);
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(null);
    }
  }

  async function save(): Promise<void> {
    setBusy("保存设置");
    setError(null);
    setNotice(null);

    try {
      const next = await launcher.saveSettings({
        provider: form.provider,
        model: form.model.trim(),
        baseUrl: form.baseUrl.trim(),
        apiKey: form.apiKey.trim() || undefined,
      });
      setStatus(next);
      setForm((current) => ({
        provider: next.settings.provider,
        model: next.settings.model,
        baseUrl: next.settings.baseUrl,
        apiKey: "",
      }));
      setNotice("已保存，重启 Runtime 后生效。");
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(null);
    }
  }

  async function bindQq(): Promise<void> {
    setBusy("QQ 扫码绑定");
    setError(null);
    setNotice(null);

    try {
      setQq(await launcher.qqBind());
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(null);
    }
  }

  async function quit(): Promise<void> {
    if (!window.confirm("退出 Kotana 将停止 Runtime 与值班台，确定继续？")) {
      return;
    }

    setBusy("退出 Kotana");
    setError(null);

    try {
      await launcher.quit();
      setNotice("已请求退出 Kotana。");
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(null);
    }
  }

  const running = status?.runtime.running ?? false;
  const hasApiKey = status?.settings.hasApiKey ?? false;

  return (
    <section className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h1 className="text-[16px] font-semibold tracking-[-.01em]">设置中心</h1>
        <p className="text-[12px] leading-5 text-desk-muted">
          Provider、API Key 与 Runtime 生命周期由 Kotana 启动器管理；保存后需要重启
          Runtime 才会生效。
        </p>
      </header>

      {error ? (
        <div className="rounded-md border border-desk-red/30 bg-desk-red-soft px-3 py-2 text-[12px] leading-5 text-desk-red">
          {error}
        </div>
      ) : null}

      {notice ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-desk-teal/30 bg-desk-teal-soft px-3 py-2 text-[12px] leading-5 text-desk-teal">
          <span>{notice}</span>
          {notice.includes("重启") ? (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void run("重启 Runtime", () => launcher.restartRuntime(), "Runtime 已重启。")}
              className="rounded border border-desk-teal/40 bg-white px-2 py-0.5 text-[11px] font-semibold text-desk-teal transition-colors hover:bg-desk-teal-soft disabled:opacity-50"
            >
              重启 Runtime
            </button>
          ) : null}
        </div>
      ) : null}

      {!status ? (
        <div className="flex items-center gap-2 rounded-md border border-desk-line bg-white px-4 py-6 text-[12px] text-desk-muted">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          正在读取启动器状态…
        </div>
      ) : (
        <>
          <StatusCard status={status} onRefresh={() => void refresh()} busy={busy !== null} />
          <SettingsFormCard
            form={form}
            hasApiKey={hasApiKey}
            busy={busy !== null}
            onChange={(patch) => setForm((current) => ({ ...current, ...patch }))}
            onSave={() => void save()}
          />
          <RuntimeActionsCard
            running={running}
            busy={busy}
            onStart={() => void run("启动 Runtime", () => launcher.startRuntime(), "Runtime 已启动。")}
            onStop={() => void run("停止 Runtime", () => launcher.stopRuntime(), "Runtime 已停止。")}
            onRestart={() => void run("重启 Runtime", () => launcher.restartRuntime(), "Runtime 已重启。")}
            onOpenConsole={() => void run("打开值班台", () => launcher.openConsole())}
            onQuit={() => void quit()}
          />
          <QqCard
            qq={qq}
            bound={status.runtime.qqBound}
            busy={busy !== null}
            onBind={() => void bindQq()}
          />
        </>
      )}
    </section>
  );
}

/** 状态摘要。 */
function StatusCard({
  status,
  onRefresh,
  busy,
}: {
  status: LauncherStatus;
  onRefresh: () => void;
  busy: boolean;
}) {
  const rows: readonly { readonly label: string; readonly value: string; readonly mono?: boolean }[] = [
    {
      label: "Runtime",
      value: status.runtime.running
        ? `运行中${status.runtime.pid ? ` · PID ${status.runtime.pid}` : ""}`
        : "已停止",
    },
    {
      label: "Provider",
      value: status.runtime.provider
        ? `${status.runtime.provider} · ${status.runtime.model ?? "未配置模型"}`
        : "未配置",
    },
    {
      label: "值班台",
      value: status.runtime.webRunning ? "运行中" : "已停止",
    },
    {
      label: "QQ",
      value: status.runtime.qqBound
        ? "已绑定"
        : `未绑定${status.runtime.qqState === "idle" ? "" : `（${status.runtime.qqState}）`}`,
    },
    {
      label: "运行环境",
      value: status.environment === "development" ? "仓库开发环境" : "便携包",
    },
    { label: "数据目录", value: status.dataDir, mono: true },
  ];

  return (
    <section className="rounded-md border border-desk-line bg-white">
      <header className="flex items-center gap-2 border-b border-desk-line px-4 py-2.5">
        <h2 className="text-[12.5px] font-semibold">运行状态</h2>
        <span
          className={
            status.runtime.running
              ? "ml-auto flex items-center gap-1.5 font-mono text-[11px] text-desk-teal"
              : "ml-auto flex items-center gap-1.5 font-mono text-[11px] text-desk-red"
          }
        >
          <i
            aria-hidden="true"
            className={
              status.runtime.running
                ? "size-1.5 rounded-full bg-desk-teal"
                : "size-1.5 rounded-full bg-desk-red"
            }
          />
          {status.runtime.running ? "在线" : "离线"}
        </span>
        <button
          type="button"
          onClick={onRefresh}
          disabled={busy}
          aria-label="刷新状态"
          title="刷新状态"
          className="grid size-6 place-items-center rounded border border-desk-line text-desk-muted transition-colors hover:bg-desk-surface-2 hover:text-desk-ink disabled:opacity-50"
        >
          <RefreshCw className="size-3" />
        </button>
      </header>

      <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1.5 px-4 py-3 text-[12px]">
        {rows.map((row) => (
          <div key={row.label} className="contents">
            <dt className="text-desk-muted">{row.label}</dt>
            <dd className={row.mono ? "break-all font-mono text-[11px] text-desk-ink-2" : "text-desk-ink"}>
              {row.value}
            </dd>
          </div>
        ))}
      </dl>

      {status.lastError ? (
        <p className="border-t border-desk-line px-4 py-2 text-[11px] leading-5 text-desk-red">
          {status.lastError}
        </p>
      ) : null}
    </section>
  );
}

/** Provider 设置表单。 */
function SettingsFormCard({
  form,
  hasApiKey,
  busy,
  onChange,
  onSave,
}: {
  form: SettingsForm;
  hasApiKey: boolean;
  busy: boolean;
  onChange: (patch: Partial<SettingsForm>) => void;
  onSave: () => void;
}) {
  return (
    <section className="rounded-md border border-desk-line bg-white">
      <header className="border-b border-desk-line px-4 py-2.5">
        <h2 className="text-[12.5px] font-semibold">Provider 与密钥</h2>
      </header>

      <div className="grid gap-3 px-4 py-3">
        <label className="grid grid-cols-[112px_minmax(0,1fr)] items-center gap-3 text-[12px]">
          <span className="text-desk-muted">Provider</span>
          <select
            value={form.provider}
            onChange={(event) => onChange({ provider: event.target.value })}
            className="h-8 rounded border border-desk-line bg-white px-2 text-[12px] outline-none focus:border-desk-teal"
          >
            {PROVIDERS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </label>

        <label className="grid grid-cols-[112px_minmax(0,1fr)] items-center gap-3 text-[12px]">
          <span className="text-desk-muted">模型</span>
          <input
            value={form.model}
            onChange={(event) => onChange({ model: event.target.value })}
            placeholder={form.provider === "openai" ? "默认 gpt-4o-mini" : "默认 deepseek-chat"}
            className="h-8 rounded border border-desk-line bg-white px-2 font-mono text-[11px] outline-none placeholder:text-[#a3ada8] focus:border-desk-teal"
          />
        </label>

        <label className="grid grid-cols-[112px_minmax(0,1fr)] items-center gap-3 text-[12px]">
          <span className="text-desk-muted">Base URL</span>
          <input
            value={form.baseUrl}
            onChange={(event) => onChange({ baseUrl: event.target.value })}
            placeholder={
              form.provider === "openai"
                ? "默认 https://api.openai.com/v1"
                : "默认 https://api.deepseek.com"
            }
            className="h-8 rounded border border-desk-line bg-white px-2 font-mono text-[11px] outline-none placeholder:text-[#a3ada8] focus:border-desk-teal"
          />
        </label>

        <label className="grid grid-cols-[112px_minmax(0,1fr)] items-center gap-3 text-[12px]">
          <span className="text-desk-muted">API Key</span>
          <input
            type="password"
            value={form.apiKey}
            onChange={(event) => onChange({ apiKey: event.target.value })}
            placeholder={hasApiKey ? "已保存，留空表示不修改" : "尚未保存"}
            autoComplete="off"
            className="h-8 rounded border border-desk-line bg-white px-2 font-mono text-[11px] outline-none placeholder:text-[#a3ada8] focus:border-desk-teal"
          />
        </label>

        {!hasApiKey ? (
          <p className="rounded border border-desk-amber/30 bg-desk-amber-soft px-2.5 py-1.5 text-[11px] leading-5 text-desk-amber">
            Kotana 仍会运行；派活与人格记忆在配置 Key 前不可用。
          </p>
        ) : null}

        <p className="text-[11px] leading-5 text-desk-muted">
          留空模型与 Base URL 时使用 Provider 默认值。保存不会热重载，需要重启 Runtime。
        </p>
      </div>

      <footer className="flex items-center gap-2 border-t border-desk-line px-4 py-2.5">
        <button
          type="button"
          disabled={busy}
          onClick={onSave}
          className="flex h-8 items-center gap-1.5 rounded bg-desk-teal px-3 text-[12px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          <Save className="size-3.5" aria-hidden="true" />
          保存设置
        </button>
        <span className="text-[11px] text-desk-muted">API Key 保存在 Windows 凭据管理器。</span>
      </footer>
    </section>
  );
}

/** Runtime 生命周期操作。 */
function RuntimeActionsCard({
  running,
  busy,
  onStart,
  onStop,
  onRestart,
  onOpenConsole,
  onQuit,
}: {
  running: boolean;
  busy: string | null;
  onStart: () => void;
  onStop: () => void;
  onRestart: () => void;
  onOpenConsole: () => void;
  onQuit: () => void;
}) {
  return (
    <section className="rounded-md border border-desk-line bg-white">
      <header className="border-b border-desk-line px-4 py-2.5">
        <h2 className="text-[12.5px] font-semibold">Runtime 控制</h2>
      </header>

      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <button
          type="button"
          disabled={busy !== null || running}
          onClick={onStart}
          className="flex h-8 items-center gap-1.5 rounded border border-desk-line px-3 text-[12px] transition-colors hover:bg-desk-surface-2 disabled:opacity-50"
        >
          <Play className="size-3.5" aria-hidden="true" />
          启动 Runtime
        </button>
        <button
          type="button"
          disabled={busy !== null || !running}
          onClick={onStop}
          className="flex h-8 items-center gap-1.5 rounded border border-desk-line px-3 text-[12px] transition-colors hover:bg-desk-surface-2 disabled:opacity-50"
        >
          <Square className="size-3.5" aria-hidden="true" />
          停止 Runtime
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={onRestart}
          className="flex h-8 items-center gap-1.5 rounded border border-desk-line px-3 text-[12px] transition-colors hover:bg-desk-surface-2 disabled:opacity-50"
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
          重启 Runtime
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={onOpenConsole}
          className="flex h-8 items-center gap-1.5 rounded border border-desk-line px-3 text-[12px] transition-colors hover:bg-desk-surface-2 disabled:opacity-50"
        >
          打开值班台
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={onQuit}
          className="ml-auto flex h-8 items-center gap-1.5 rounded border border-desk-red/30 px-3 text-[12px] text-desk-red transition-colors hover:bg-desk-red-soft disabled:opacity-50"
        >
          <Power className="size-3.5" aria-hidden="true" />
          退出 Kotana
        </button>
      </div>

      {busy ? (
        <p className="flex items-center gap-2 border-t border-desk-line px-4 py-2 text-[11px] text-desk-muted">
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          {busy}…
        </p>
      ) : null}
    </section>
  );
}

/** QQ 扫码绑定。 */
function QqCard({
  qq,
  bound,
  busy,
  onBind,
}: {
  qq: QqBindStatus;
  bound: boolean;
  busy: boolean;
  onBind: () => void;
}) {
  return (
    <section className="rounded-md border border-desk-line bg-white">
      <header className="flex items-center gap-2 border-b border-desk-line px-4 py-2.5">
        <h2 className="text-[12.5px] font-semibold">QQ 通道</h2>
        <span className="ml-auto text-[11px] text-desk-muted">
          {bound ? "已绑定" : "未绑定"}
        </span>
      </header>

      <div className="flex flex-wrap items-start gap-4 px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <p className="text-[12px] leading-5 text-desk-muted">
            扫码绑定后，QQ 私聊由 Kotana 接管。二维码只在本机值班台显示。
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={onBind}
            className="flex h-8 w-fit items-center gap-1.5 rounded border border-desk-line px-3 text-[12px] transition-colors hover:bg-desk-surface-2 disabled:opacity-50"
          >
            <QrCode className="size-3.5" aria-hidden="true" />
            开始扫码绑定
          </button>
          <p className="text-[11px] leading-5 text-desk-muted">{qqStateText(qq)}</p>
        </div>

        {qq.state === "qr" ? (
          <div
            className="size-[168px] shrink-0 rounded border border-desk-line bg-white p-2 [&_svg]:size-full"
            // 二维码 SVG 来自本机 Runtime 的 qrcode 库，不经过外部输入。
            dangerouslySetInnerHTML={{ __html: qq.qrSvg }}
          />
        ) : null}
      </div>
    </section>
  );
}

/** QQ 阶段的可读说明。 */
function qqStateText(qq: QqBindStatus): string {
  switch (qq.state) {
    case "idle":
      return "尚未开始扫码。";
    case "waiting":
      return "等待 QQ 客户端返回二维码…";
    case "qr":
      return "请使用手机 QQ 扫描右侧二维码。";
    case "connected":
      return "扫码成功，QQ 已绑定。";
    case "failed":
      return `绑定失败：${qq.error}`;
  }
}

/** 把异常转成可以展示的一句话。 */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "发生了未知错误。";
}
