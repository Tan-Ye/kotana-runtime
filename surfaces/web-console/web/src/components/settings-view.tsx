import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Loader2,
  Play,
  Power,
  QrCode,
  RefreshCw,
  Save,
  Square,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { hasTauriIpc } from "@/lib/ipc";
import {
  createLauncherTransport,
  type LauncherStatus,
  type QqBindStatus,
} from "@/lib/launcher-transport";
import { PageHeader } from "@/components/page-header";
import { NoticeBanner, StateView, StatusChip } from "@/components/desk-ui";
import { WebExplorerConfigCard } from "@/components/web-explorer-config-card";
import { mergeSettingsFormOnRefresh } from "@/lib/view-helpers";
import type {
  UpdateWebExplorerConfigInputView,
  WebExplorerConfigSnapshotView,
} from "@/lib/types";

/** 模型服务下拉选项。 */
const PROVIDERS: readonly { readonly value: string; readonly label: string }[] = [
  { value: "deepseek", label: "DeepSeek" },
  { value: "openai", label: "OpenAI 兼容" },
];

/** 表单字段。 */
export interface SettingsForm {
  provider: string;
  model: string;
  baseUrl: string;
  apiKey: string;
}

export const EMPTY_FORM: SettingsForm = {
  provider: "deepseek",
  model: "",
  baseUrl: "",
  apiKey: "",
};

/**
 * 设置中心。
 *
 * 通过启动器控制面保存模型服务与 API Key、启停 Kotana 主程序和绑定 QQ；
 * 执行者管理已提升为一级页面，这里只保留指向它的入口。
 */
export function SettingsView({
  onOpenAgents,
  onOpenOnboarding,
  onOpenDoctor,
  getWebConfig,
  updateWebConfig,
}: {
  onOpenAgents?: () => void;
  onOpenOnboarding: () => void;
  onOpenDoctor?: () => void;
  getWebConfig?: () => Promise<WebExplorerConfigSnapshotView>;
  updateWebConfig?: (
    patch: UpdateWebExplorerConfigInputView,
  ) => Promise<WebExplorerConfigSnapshotView>;
}) {
  const launcher = useMemo(() => createLauncherTransport(), []);
  const [status, setStatus] = useState<LauncherStatus | null>(null);
  const [form, setForm] = useState<SettingsForm>(EMPTY_FORM);
  const [formDirty, setFormDirty] = useState(false);
  const formDirtyRef = useRef(false);
  const [confirmQuitOpen, setConfirmQuitOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [qq, setQq] = useState<QqBindStatus>({ state: "idle" });
  const runtimeRunning = status?.runtime.running ?? false;

  /** 读取状态并按需同步表单；用户有未保存编辑时不覆盖表单输入。 */
  function applyStatus(
    next: LauncherStatus,
    options: { readonly forceForm?: boolean } = {},
  ): void {
    setStatus(next);
    setForm((current) =>
      mergeSettingsFormOnRefresh(current, next.settings, {
        dirty: formDirtyRef.current,
        forceForm: options.forceForm,
      }),
    );
    if (options.forceForm) {
      formDirtyRef.current = false;
      setFormDirty(false);
    }
  }

  function updateForm(patch: Partial<SettingsForm>): void {
    formDirtyRef.current = true;
    setFormDirty(true);
    setForm((current) => ({ ...current, ...patch }));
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
        applyStatus(next, { forceForm: true });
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

  // QQ 扫码轮询：带防重入锁与卸载守卫，避免慢请求并发叠加。
  useEffect(() => {
    if (qq.state !== "waiting" && qq.state !== "qr") return;

    let active = true;
    let inFlight = false;

    const timer = window.setInterval(() => {
      if (inFlight) return;
      inFlight = true;

      launcher
        .qqStatus()
        .then((next) => {
          if (!active) return;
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
        })
        .finally(() => {
          inFlight = false;
        });
    }, 1_500);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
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
      applyStatus(next, { forceForm: true });
      setNotice("已保存，启动器正在重启 Kotana 主程序以应用新配置。");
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

  /** 本次进程内启停桌宠；不修改随 Kotana 启动偏好。 */
  async function togglePet(enabled: boolean): Promise<void> {
    setBusy(enabled ? "启动桌宠" : "停止桌宠");
    setError(null);
    setNotice(null);

    try {
      const next = await launcher.setPetEnabled(enabled);
      setStatus(next);
      setNotice(
        enabled
          ? "桌宠已启动，仅本次运行生效。"
          : "桌宠已停止，仅本次运行生效；任务、QQ 与主程序不受影响，下次启动按「随 Kotana 启动」决定。",
      );
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(null);
    }
  }

  /** 修改随 Kotana 启动的持久化偏好。 */
  async function togglePetAutostart(enabled: boolean): Promise<void> {
    setBusy(enabled ? "开启随 Kotana 启动" : "关闭随 Kotana 启动");
    setError(null);
    setNotice(null);

    try {
      const next = await launcher.setPetAutostart(enabled);
      setStatus(next);
      setNotice(
        enabled
          ? "已开启：下次启动 Kotana 会自动拉起桌宠。"
          : "已关闭：下次启动 Kotana 不再自动拉起桌宠。",
      );
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(null);
    }
  }

  /** 修改 Kotana 的 Windows 当前用户开机自启。 */
  async function toggleAutostart(enabled: boolean): Promise<void> {
    setBusy(enabled ? "开启 Kotana 开机自启" : "关闭 Kotana 开机自启");
    setError(null);
    setNotice(null);

    try {
      const next = await launcher.setAutostart(enabled);
      setStatus(next);
      setNotice(
        enabled
          ? "已开启：Windows 登录后会自动启动 Kotana。"
          : "已关闭：Kotana 不会再随 Windows 登录启动。",
      );
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(null);
    }
  }

  async function confirmQuit(): Promise<void> {
    setBusy("退出 Kotana");
    setError(null);

    try {
      await launcher.quit();
      setConfirmQuitOpen(false);
      setNotice("已请求退出 Kotana。");
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(null);
    }
  }

  const running = runtimeRunning;
  const hasApiKey = status?.settings.hasApiKey ?? false;

  return (
    <section className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <PageHeader
        group="系统"
        title="设置中心"
        summary="模型服务、主程序启停、QQ 与桌宠都在这里；保存后启动器会自动重启主程序，让配置生效。"
        status={
          status ? (
            <>
              <StatusChip tone={status.runtime.running ? "ok" : "bad"}>
                {status.runtime.running ? "主程序运行中" : "主程序已停止"}
              </StatusChip>
              <StatusChip tone={hasApiKey ? "ok" : "warn"}>
                {hasApiKey
                  ? `${status.settings.provider} · ${status.settings.model || "未配置模型"}`
                  : "模型服务未配置"}
              </StatusChip>
              <StatusChip tone={status.runtime.qqBound ? "ok" : "neutral"}>
                QQ {status.runtime.qqBound ? "已绑定" : "未绑定"}
              </StatusChip>
              <StatusChip tone={status.runtime.petRunning ? "ok" : "neutral"}>
                桌宠 {status.runtime.petRunning ? "运行中" : "已停止"}
              </StatusChip>
            </>
          ) : (
            <StatusChip tone="neutral">正在读取启动器状态</StatusChip>
          )
        }
        meta={
          status ? (
            <>
              <span>主界面 {status.runtime.webRunning ? "运行中" : "已停止"}</span>
              <span>随 Kotana 启动 {status.settings.petEnabled ? "开启" : "关闭"}</span>
              {status.runtime.pid ? <span>PID {status.runtime.pid}</span> : null}
            </>
          ) : undefined
        }
      />

      {error && status ? <NoticeBanner tone="error">{error}</NoticeBanner> : null}
      {notice ? <NoticeBanner tone="success">{notice}</NoticeBanner> : null}

      {!status ? (
        <div
          className="flex flex-1 items-center justify-center rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          {error ? (
            <StateView
              kind={/权限|forbidden|denied/i.test(error) ? "permission" : "error"}
              title={
                /权限|forbidden|denied/i.test(error)
                  ? "没有访问启动器的权限"
                  : "读取启动器状态失败"
              }
              hint={error}
              action={
                <button
                  type="button"
                  onClick={() => void refresh()}
                  className="rounded-xl border border-desk-line-2 bg-desk-surface px-3 py-1.5 text-[12px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal"
                >
                  重试
                </button>
              }
            />
          ) : (
            <StateView
              kind="loading"
              title="正在读取启动器状态…"
              hint="设置由启动器管理；启动器没运行时，这里会给出可读错误。"
            />
          )}
        </div>
      ) : (
        <>
          <StatusCard
            status={status}
            onRefresh={() => void refresh()}
            busy={busy !== null}
          />
          <SettingsFormCard
            form={form}
            hasApiKey={hasApiKey}
            dirty={formDirty}
            busy={busy !== null}
            onChange={updateForm}
            onSave={() => void save()}
          />
          <RuntimeActionsCard
            running={running}
            busy={busy}
            confirmQuitOpen={confirmQuitOpen}
            onStart={() =>
              void run(
                "启动主程序",
                () => launcher.startRuntime(),
                "Kotana 主程序已启动。",
              )
            }
            onStop={() =>
              void run(
                "停止主程序",
                () => launcher.stopRuntime(),
                "Kotana 主程序已停止。",
              )
            }
            onRestart={() =>
              void run(
                "重启主程序",
                () => launcher.restartRuntime(),
                "Kotana 主程序已重启。",
              )
            }
            onOpenConsole={() => void run("打开主界面", () => launcher.openConsole())}
            onRequestQuit={() => setConfirmQuitOpen(true)}
            onCancelQuit={() => setConfirmQuitOpen(false)}
            onConfirmQuit={() => void confirmQuit()}
          />
          <QqCard
            qq={qq}
            bound={status.runtime.qqBound}
            busy={busy !== null}
            onBind={() => void bindQq()}
          />
          <PetCard
            autostart={status.settings.petEnabled}
            running={status.runtime.petRunning}
            runtimeRunning={status.runtime.running}
            busy={busy !== null}
            onToggleSession={(enabled) => void togglePet(enabled)}
            onToggleAutostart={(enabled) => void togglePetAutostart(enabled)}
          />
          <AutostartCard
            configured={status.settings.autostartConfigured}
            enabled={status.settings.autostartEnabled}
            conflict={status.settings.autostartConflict}
            supported={status.settings.autostartSupported}
            busy={busy !== null}
            onToggle={(enabled) => void toggleAutostart(enabled)}
          />
          {getWebConfig && updateWebConfig ? (
            <WebExplorerConfigCard
              getWebConfig={getWebConfig}
              updateWebConfig={updateWebConfig}
              disabledReason={
                runtimeRunning
                  ? null
                  : "Kotana 主程序尚未运行，启动后可读取和修改联网探索设置。"
              }
            />
          ) : null}

          <div
            className={
              onOpenAgents && onOpenDoctor
                ? "grid gap-2.5 sm:grid-cols-3"
                : onOpenAgents || onOpenDoctor
                  ? "grid gap-2.5 sm:grid-cols-2"
                  : "grid gap-2.5"
            }
          >
            <ShortcutCard
              title="首次使用引导"
              hint="连接模型服务 → 安装执行者 → 试第一句。"
              action="重新打开 →"
              onClick={onOpenOnboarding}
            />
            {onOpenAgents ? (
              <ShortcutCard
                title="执行者管理"
                hint="安装、测试与指定路径。"
                action="打开执行者 →"
                onClick={onOpenAgents}
              />
            ) : null}
            {onOpenDoctor ? (
              <ShortcutCard
                title="自检与诊断"
                hint="检查数据目录、模型服务与磁盘，导出诊断包。"
                action="打开自检 →"
                onClick={onOpenDoctor}
              />
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}

/** 设置页底部的跳转卡片。 */
function ShortcutCard({
  title,
  hint,
  action,
  onClick,
}: {
  title: string;
  hint: string;
  action: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-desk-line bg-desk-surface px-4 py-3 text-left transition-colors hover:border-desk-teal/40 hover:bg-desk-surface-2"
      style={{ boxShadow: "var(--k-shadow-sm)" }}
    >
      <span className="min-w-0">
        <span className="block text-[13px] font-semibold text-desk-ink">{title}</span>
        <span className="mt-0.5 block text-[11.5px] leading-5 text-desk-muted">
          {hint}
        </span>
      </span>
      <span className="text-[11.5px] font-semibold text-desk-teal">{action}</span>
    </button>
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
  const rows: readonly {
    readonly label: string;
    readonly value: string;
    readonly mono?: boolean;
  }[] = [
    {
      label: "Kotana 主程序",
      value: status.runtime.running
        ? `运行中${status.runtime.pid ? ` · PID ${status.runtime.pid}` : ""}`
        : "已停止",
    },
    {
      label: "模型服务",
      value: status.runtime.provider
        ? `${status.runtime.provider} · ${status.runtime.model ?? "未配置模型"}`
        : "未配置",
    },
    {
      label: "主界面",
      value: status.runtime.webRunning ? "运行中" : "已停止",
    },
    {
      label: "QQ",
      value: status.runtime.qqBound
        ? "已绑定"
        : `未绑定${status.runtime.qqState === "idle" ? "" : `（${status.runtime.qqState}）`}`,
    },
    {
      label: "桌宠",
      value: status.runtime.petRunning
        ? `运行中 · 随启动${status.settings.petEnabled ? "开启" : "关闭"}`
        : `已停止 · 随启动${status.settings.petEnabled ? "开启" : "关闭"}`,
    },
    {
      label: "开机自启",
      value: !status.settings.autostartSupported
        ? "开发环境未启用"
        : status.settings.autostartEnabled
          ? "已开启"
          : status.settings.autostartConflict
            ? "同名项指向其它程序"
            : status.settings.autostartConfigured
              ? "检测到旧 Kotana 路径"
              : "未开启",
    },
    {
      label: "运行环境",
      value: status.environment === "development" ? "仓库开发环境" : "便携包",
    },
    { label: "数据目录", value: status.dataDir, mono: true },
  ];

  return (
    <section
      className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
      style={{ boxShadow: "var(--k-shadow-sm)" }}
    >
      <header className="flex items-center gap-2 border-b border-desk-line bg-desk-surface-2 px-4 py-3">
        <h2 className="text-[13px] font-semibold text-desk-ink">运行状态</h2>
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
          className="grid size-7 place-items-center rounded-lg border border-desk-line bg-desk-surface text-desk-muted transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
        >
          <RefreshCw className="size-3.5" />
        </button>
      </header>

      <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-2 px-4 py-3.5 text-[12px]">
        {rows.map((row) => (
          <div key={row.label} className="contents">
            <dt className="text-desk-muted">{row.label}</dt>
            <dd
              className={
                row.mono
                  ? "break-all font-mono text-[11.5px] text-desk-ink-2"
                  : "text-desk-ink"
              }
            >
              {row.value}
            </dd>
          </div>
        ))}
      </dl>

      {status.lastError ? (
        <p className="border-t border-desk-line bg-desk-red-soft/60 px-4 py-2.5 text-[11.5px] leading-5 text-desk-red">
          {status.lastError}
        </p>
      ) : null}
    </section>
  );
}

/** 模型服务设置表单。 */
export function SettingsFormCard({
  form,
  hasApiKey,
  dirty = false,
  busy,
  onChange,
  onSave,
}: {
  form: SettingsForm;
  hasApiKey: boolean;
  dirty?: boolean;
  busy: boolean;
  onChange: (patch: Partial<SettingsForm>) => void;
  onSave: () => void;
}) {
  return (
    <section
      className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
      style={{ boxShadow: "var(--k-shadow-sm)" }}
    >
      <header className="flex items-center justify-between gap-2 border-b border-desk-line bg-desk-surface-2 px-4 py-3">
        <h2 className="text-[13px] font-semibold text-desk-ink">模型服务与密钥</h2>
        {dirty ? (
          <span className="rounded-md bg-desk-amber-soft px-2 py-0.5 text-[11px] font-medium text-desk-amber">
            有未保存修改
          </span>
        ) : null}
      </header>

      <div className="grid gap-3 px-4 py-4">
        <label className="grid grid-cols-[112px_minmax(0,1fr)] items-center gap-3 text-[12px] max-[640px]:grid-cols-1 max-[640px]:gap-1">
          <span className="text-desk-muted">模型服务</span>
          <select
            value={form.provider}
            onChange={(event) => onChange({ provider: event.target.value })}
            className="h-8 rounded-xl border border-desk-line bg-desk-surface-2 px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal focus:bg-desk-surface"
          >
            {PROVIDERS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </label>

        <label className="grid grid-cols-[112px_minmax(0,1fr)] items-center gap-3 text-[12px] max-[640px]:grid-cols-1 max-[640px]:gap-1">
          <span className="text-desk-muted">模型</span>
          <input
            value={form.model}
            onChange={(event) => onChange({ model: event.target.value })}
            placeholder={
              form.provider === "openai" ? "默认 gpt-4o-mini" : "默认 deepseek-chat"
            }
            className="h-8 rounded-xl border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[11.5px] text-desk-ink outline-none placeholder:text-desk-muted focus:border-desk-teal focus:bg-desk-surface"
          />
        </label>

        <label className="grid grid-cols-[112px_minmax(0,1fr)] items-center gap-3 text-[12px] max-[640px]:grid-cols-1 max-[640px]:gap-1">
          <span className="text-desk-muted">Base URL</span>
          <input
            value={form.baseUrl}
            onChange={(event) => onChange({ baseUrl: event.target.value })}
            placeholder={
              form.provider === "openai"
                ? "默认 https://api.openai.com/v1"
                : "默认 https://api.deepseek.com"
            }
            className="h-8 rounded-xl border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[11.5px] text-desk-ink outline-none placeholder:text-desk-muted focus:border-desk-teal focus:bg-desk-surface"
          />
        </label>

        <label className="grid grid-cols-[112px_minmax(0,1fr)] items-center gap-3 text-[12px] max-[640px]:grid-cols-1 max-[640px]:gap-1">
          <span className="text-desk-muted">API Key</span>
          <input
            type="password"
            value={form.apiKey}
            onChange={(event) => onChange({ apiKey: event.target.value })}
            placeholder={hasApiKey ? "已保存，留空表示不修改" : "尚未保存"}
            autoComplete="off"
            className="h-8 rounded-xl border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[11.5px] text-desk-ink outline-none placeholder:text-desk-muted focus:border-desk-teal focus:bg-desk-surface"
          />
        </label>

        {!hasApiKey ? (
          <p className="rounded-xl border border-desk-amber/30 bg-desk-amber-soft px-3 py-2 text-[11.5px] leading-5 text-desk-amber">
            Kotana 仍会运行；没配置 API Key 前，派活与记忆不可用，填好后保存即可。
          </p>
        ) : null}

        <p className="text-[11.5px] leading-5 text-desk-muted">
          留空模型与 Base URL 时使用模型服务的默认值。保存后启动器会自动重启 Kotana 主程序，
          新配置无需手动重启即可生效。
        </p>
      </div>

      <footer className="flex flex-wrap items-center gap-2.5 border-t border-desk-line bg-desk-surface-2/60 px-4 py-3">
        <button
          type="button"
          disabled={busy}
          onClick={onSave}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 text-[12px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          <Save className="size-3.5" aria-hidden="true" />
          保存设置
        </button>
        <span className="text-[11.5px] text-desk-muted">
          API Key 保存在 Windows 凭据管理器。
        </span>
      </footer>
    </section>
  );
}

/** Kotana 主程序的生命周期操作。 */
function RuntimeActionsCard({
  running,
  busy,
  confirmQuitOpen,
  onStart,
  onStop,
  onRestart,
  onOpenConsole,
  onRequestQuit,
  onCancelQuit,
  onConfirmQuit,
}: {
  running: boolean;
  busy: string | null;
  confirmQuitOpen: boolean;
  onStart: () => void;
  onStop: () => void;
  onRestart: () => void;
  onOpenConsole: () => void;
  onRequestQuit: () => void;
  onCancelQuit: () => void;
  onConfirmQuit: () => void;
}) {
  return (
    <section
      className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
      style={{ boxShadow: "var(--k-shadow-sm)" }}
    >
      <header className="border-b border-desk-line bg-desk-surface-2 px-4 py-3">
        <h2 className="text-[13px] font-semibold text-desk-ink">Kotana 主程序</h2>
      </header>

      <div className="flex flex-wrap items-center gap-2 px-4 py-3.5">
        <button
          type="button"
          disabled={busy !== null || running}
          onClick={onStart}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
        >
          <Play className="size-3.5" aria-hidden="true" />
          启动
        </button>
        <button
          type="button"
          disabled={busy !== null || !running}
          onClick={onStop}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
        >
          <Square className="size-3.5" aria-hidden="true" />
          停止
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={onRestart}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
          重启
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={onOpenConsole}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
        >
          打开主界面
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={onRequestQuit}
          className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-red/40 bg-desk-surface px-3 text-[12px] font-medium text-desk-red transition-colors hover:bg-desk-red-soft disabled:opacity-50"
        >
          <Power className="size-3.5" aria-hidden="true" />
          退出 Kotana
        </button>
      </div>

      {confirmQuitOpen ? (
        <div
          role="alertdialog"
          aria-label="确认退出 Kotana"
          className="border-t border-desk-red/30 bg-desk-red-soft px-4 py-3 text-[12px]"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 size-4 shrink-0 text-desk-red"
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-desk-red">确认退出 Kotana？</p>
              <p className="mt-1 text-[11.5px] leading-5 text-desk-ink-2">
                退出会停止 Kotana 主程序、QQ 通道、桌宠与当前主界面。
              </p>
              <div className="mt-2.5 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={onConfirmQuit}
                  className="rounded-lg bg-desk-red px-3 py-1 text-[11.5px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
                >
                  确认退出
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={onCancelQuit}
                  className="rounded-lg border border-desk-line-2 bg-desk-surface px-3 py-1 text-[11.5px] font-medium text-desk-ink-2 transition hover:text-desk-ink disabled:opacity-50"
                >
                  取消
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {busy ? (
        <p className="flex items-center gap-2 border-t border-desk-line px-4 py-2.5 text-[11.5px] text-desk-muted">
          <Loader2 className="size-3.5 animate-spin text-desk-teal" aria-hidden="true" />
          {busy}…
        </p>
      ) : null}
    </section>
  );
}

/** Kotana 当前用户开机自启。 */
function AutostartCard({
  configured,
  enabled,
  conflict,
  supported,
  busy,
  onToggle,
}: {
  configured: boolean;
  enabled: boolean;
  conflict: boolean;
  supported: boolean;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
}) {
  return (
    <section
      className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
      style={{ boxShadow: "var(--k-shadow-sm)" }}
    >
      <header className="border-b border-desk-line bg-desk-surface-2 px-4 py-3">
        <h2 className="text-[13px] font-semibold text-desk-ink">Kotana 开机自启</h2>
      </header>
      <div className="space-y-3 px-4 py-3.5">
        <p className="text-[12px] leading-5 text-desk-ink-2">
          使用当前 Windows 用户的启动项，不需要管理员权限。启动器会在用户登录时启动，主程序和桌宠仍按各自设置运行。
        </p>
        {!supported ? (
          <p className="text-[11.5px] leading-5 text-desk-muted">
            当前是仓库开发环境，为避免污染开发机，不提供开机自启写入；便携包启动器可开启此功能。
          </p>
        ) : null}
        {supported && conflict ? (
          <p className="rounded-xl border border-desk-red/30 bg-desk-red-soft px-3 py-2 text-[11.5px] leading-5 text-desk-red">
            检测到同名启动项指向其它程序。为避免覆盖或误删，Kotana 不会修改它；请先在 Windows 启动应用设置中处理冲突。
          </p>
        ) : null}
        {supported && configured && !enabled && !conflict ? (
          <p className="text-[11.5px] leading-5 text-desk-muted">
            检测到旧的 Kotana 启动器路径。开启后会迁移到当前启动器路径。
          </p>
        ) : null}
        <label className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-xl border border-desk-line-2 bg-desk-surface-2 px-3 text-[12px] text-desk-ink">
          <input
            type="checkbox"
            checked={enabled}
            disabled={busy || !supported || conflict}
            onChange={(event) => onToggle(event.target.checked)}
            className="size-3.5 accent-desk-teal"
          />
          随 Windows 登录启动 Kotana
        </label>
      </div>
    </section>
  );
}

/** 桌宠开关。 */
function PetCard({
  autostart,
  running,
  runtimeRunning,
  busy,
  onToggleSession,
  onToggleAutostart,
}: {
  autostart: boolean;
  running: boolean;
  runtimeRunning: boolean;
  busy: boolean;
  onToggleSession: (enabled: boolean) => void;
  onToggleAutostart: (enabled: boolean) => void;
}) {
  return (
    <section
      className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
      style={{ boxShadow: "var(--k-shadow-sm)" }}
    >
      <header className="flex items-center gap-2 border-b border-desk-line bg-desk-surface-2 px-4 py-3">
        <h2 className="text-[13px] font-semibold text-desk-ink">桌宠</h2>
        <span className="ml-auto text-[11.5px] text-desk-muted">
          {running ? "运行中" : "已停止"}
        </span>
      </header>

      <div className="space-y-3 px-4 py-3.5">
        <p className="text-[12px] leading-5 text-desk-ink-2">
          <b className="font-semibold text-desk-ink">定位：</b>
          桌宠是 Kotana 的桌面入口和状态指示，不是另一个助手，也不持有会话。
          对话与任务始终在 Kotana 主程序里，主界面只是查看窗口；关闭桌宠不会中断任务、QQ 或主程序。
        </p>
        <p className="text-[11.5px] leading-5 text-desk-muted">
          「本次运行」只影响当前 Kotana 进程里的这个入口；「随 Kotana 启动」决定下次启动是否自动拉起。
          桌宠不再显示自己的系统托盘图标，统一由 Kotana 托盘管理。
        </p>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={busy || !runtimeRunning}
            title={
              runtimeRunning
                ? undefined
                : "Kotana 主程序未运行，无法操作本次运行的桌宠"
            }
            onClick={() => onToggleSession(!running)}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
          >
            {running ? (
              <Square className="size-3.5" aria-hidden="true" />
            ) : (
              <Play className="size-3.5" aria-hidden="true" />
            )}
            {running ? "关闭桌宠（本次运行）" : "启动桌宠（本次运行）"}
          </button>

          <label className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-xl border border-desk-line-2 bg-desk-surface-2 px-3 text-[12px] text-desk-ink">
            <input
              type="checkbox"
              checked={autostart}
              disabled={busy}
              onChange={(event) => onToggleAutostart(event.target.checked)}
              className="size-3.5 accent-desk-teal"
            />
            随 Kotana 启动
          </label>
        </div>

        <PetAppearancePanel runtimeRunning={runtimeRunning} petRunning={running} />
      </div>
    </section>
  );
}

interface PetSkinSummaryView {
  readonly id: string;
  readonly name: string;
  readonly provider?: string;
  readonly actions: readonly { readonly id: string; readonly label: string }[];
}

interface PetPreferenceStateView {
  readonly running: boolean;
  readonly skinId: string;
  readonly hasSkins?: boolean;
  readonly skinsHint?: string;
  readonly settings: {
    readonly skinId: string;
    readonly skinMode: "manual" | "follow-provider";
    readonly layerMode?: "topmost" | "normal" | "bottom";
    readonly scale: number;
    readonly locked: boolean;
    readonly confineToScreen: boolean;
    readonly casualEnabled: boolean;
    readonly walkEnabled: boolean;
    readonly sleepAfterMinutes: number;
    readonly muted: boolean;
    readonly volume: number;
  };
  readonly skins: readonly PetSkinSummaryView[];
}

/** 桌宠形象（多皮肤包）与运行偏好面板；通过 Kotana `pet.*` 接口热更新。 */
function PetAppearancePanel({
  runtimeRunning,
  petRunning,
}: {
  runtimeRunning: boolean;
  petRunning: boolean;
}) {
  const [petState, setPetState] = useState<PetPreferenceStateView | null>(null);
  const [saving, setSaving] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  const loadPetState = async () => {
    if (!hasTauriIpc() || !runtimeRunning) return;
    try {
      const data = await invoke<PetPreferenceStateView>("kotana_request", {
        method: "pet.get",
        payload: {},
      });
      setPetState(data);
    } catch {
      // 主程序未就绪时静默忽略
    }
  };

  useEffect(() => {
    void loadPetState();
  }, [runtimeRunning, petRunning]);

  const applyPatch = async (patch: Record<string, unknown>, message?: string) => {
    if (!hasTauriIpc() || !runtimeRunning) return;
    setSaving(true);
    setHint(null);
    try {
      const next = await invoke<PetPreferenceStateView>("kotana_request", {
        method: "pet.update",
        payload: patch,
      });
      setPetState(next);
      if (message) setHint(message);
    } catch (cause) {
      setHint(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const refreshSkins = async () => {
    if (!hasTauriIpc() || !runtimeRunning) return;
    setSaving(true);
    try {
      await invoke("kotana_request", { method: "pet.skins.refresh", payload: {} });
      setTimeout(() => {
        void loadPetState();
      }, 200);
      setHint("已重新扫描皮肤目录。");
    } catch (cause) {
      setHint(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  if (!petState) return null;

  const { settings, skins } = petState;

  return (
    <div className="space-y-3 border-t border-desk-line pt-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-[12.5px] font-semibold text-desk-ink">
            形象与偏好（多皮肤包）
          </h3>
          <p className="text-[11px] text-desk-muted">
            将 DeepSeek / Claude / Gemini / GPT 等皮肤包放入皮肤目录后点击刷新即可自动识别。
          </p>
        </div>
        <button
          type="button"
          disabled={saving || !petRunning}
          onClick={() => void refreshSkins()}
          className="inline-flex h-7 items-center gap-1 rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 text-[11.5px] text-desk-ink-2 hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
        >
          <RefreshCw className="size-3" aria-hidden="true" />
          刷新形象
        </button>
      </div>

      {petState.hasSkins === false ? (
        <NoticeBanner tone="warn">
          {petState.skinsHint ??
            "未检测到可用桌宠素材，请先运行 `pnpm pet:sync-skins` 拉取角色素材后再启动桌宠。"}
        </NoticeBanner>
      ) : null}

      {skins.length > 0 ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {skins.map((skin) => {
            const active = skin.id === settings.skinId;
            return (
              <button
                key={skin.id}
                type="button"
                disabled={saving}
                onClick={() =>
                  void applyPatch(
                    { skinId: skin.id },
                    `已切换桌宠形象为「${skin.name}」。`,
                  )
                }
                className={`rounded-xl border px-3 py-2 text-left transition-colors ${
                  active
                    ? "border-desk-teal bg-desk-teal/10 text-desk-ink"
                    : "border-desk-line-2 bg-desk-surface-2 text-desk-ink-2 hover:border-desk-teal"
                }`}
              >
                <div className="text-[12px] font-medium">{skin.name}</div>
                <div className="mt-0.5 text-[10.5px] text-desk-muted">
                  {skin.provider ? `${skin.provider} · ` : ""}
                  {skin.actions.length} 个动作
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        <p className="text-[11.5px] text-desk-muted">
          当前形象：{settings.skinId}（启动桌宠后可查看动态扫描的形象与动作列表）
        </p>
      )}

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-[11.5px] text-desk-ink-2">
          <span>形象切换模式</span>
          <select
            value={settings.skinMode}
            disabled={saving}
            onChange={(event) =>
              void applyPatch({
                skinMode: event.target.value as "manual" | "follow-provider",
              })
            }
            className="h-8 rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 text-[12px] text-desk-ink"
          >
            <option value="manual">手动指定形象</option>
            <option value="follow-provider">跟随当前模型自动切换</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-[11.5px] text-desk-ink-2">
          <span>图层优先级</span>
          <select
            value={settings.layerMode ?? "topmost"}
            disabled={saving}
            onChange={(event) => {
              const layerMode = event.target.value as
                | "topmost"
                | "normal"
                | "bottom";
              const labels = {
                topmost: "始终置顶",
                normal: "普通窗口",
                bottom: "贴近桌面底层",
              };
              void applyPatch(
                { layerMode },
                `已切换桌宠图层优先级为「${labels[layerMode]}」。`,
              );
            }}
            className="h-8 rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 text-[12px] text-desk-ink"
          >
            <option value="topmost">始终置顶（在所有窗口上方）</option>
            <option value="normal">普通窗口（可被其他窗口遮挡）</option>
            <option value="bottom">贴近桌面底层（不遮挡工作窗口）</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-[11.5px] text-desk-ink-2">
          <span>缩放倍率：{settings.scale.toFixed(2)}x</span>
          <input
            type="range"
            min={0.5}
            max={2.0}
            step={0.05}
            value={settings.scale}
            disabled={saving}
            onChange={(event) =>
              void applyPatch({ scale: Number(event.target.value) })
            }
            className="accent-desk-teal"
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-desk-ink">
          <input
            type="checkbox"
            checked={settings.locked}
            disabled={saving}
            onChange={(event) => void applyPatch({ locked: event.target.checked })}
            className="size-3.5 accent-desk-teal"
          />
          锁定位置
        </label>

        <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-desk-ink">
          <input
            type="checkbox"
            checked={settings.casualEnabled}
            disabled={saving}
            onChange={(event) =>
              void applyPatch({ casualEnabled: event.target.checked })
            }
            className="size-3.5 accent-desk-teal"
          />
          空闲休闲动作
        </label>

        <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-desk-ink">
          <input
            type="checkbox"
            checked={settings.walkEnabled}
            disabled={saving || settings.locked}
            onChange={(event) =>
              void applyPatch(
                { walkEnabled: event.target.checked },
                event.target.checked
                  ? "已开启桌面自主散步。"
                  : "已关闭桌面自主散步。",
              )
            }
            className="size-3.5 accent-desk-teal"
          />
          桌面自主散步
        </label>

        <label className="inline-flex items-center gap-1.5 text-[12px] text-desk-ink">
          <span>定时睡眠</span>
          <select
            value={settings.sleepAfterMinutes ?? 0}
            disabled={saving}
            onChange={(event) =>
              void applyPatch({
                sleepAfterMinutes: Number(event.target.value),
              })
            }
            className="h-7 rounded-lg border border-desk-line-2 bg-desk-surface px-2 text-[11.5px] text-desk-ink"
          >
            <option value={0}>关闭</option>
            <option value={5}>5 分钟无交互</option>
            <option value={15}>15 分钟无交互</option>
            <option value={30}>30 分钟无交互</option>
            <option value={60}>60 分钟无交互</option>
          </select>
        </label>

        <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-desk-ink">
          <input
            type="checkbox"
            checked={settings.muted}
            disabled={saving}
            onChange={(event) => void applyPatch({ muted: event.target.checked })}
            className="size-3.5 accent-desk-teal"
          />
          静音
        </label>

        <label className="inline-flex items-center gap-2 text-[11.5px] text-desk-ink-2">
          <span>音量 {Math.round(settings.volume * 100)}%</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={settings.volume}
            disabled={saving || settings.muted}
            onChange={(event) =>
              void applyPatch({ volume: Number(event.target.value) })
            }
            className="w-24 accent-desk-teal"
          />
        </label>
      </div>

      {hint ? <p className="text-[11.5px] text-desk-teal">{hint}</p> : null}
    </div>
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
    <section
      className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
      style={{ boxShadow: "var(--k-shadow-sm)" }}
    >
      <header className="flex items-center gap-2 border-b border-desk-line bg-desk-surface-2 px-4 py-3">
        <h2 className="text-[13px] font-semibold text-desk-ink">QQ 通道</h2>
        <span className="ml-auto text-[11.5px] text-desk-muted">
          {bound ? "已绑定" : "未绑定"}
        </span>
      </header>

      <div className="flex flex-wrap items-start gap-4 px-4 py-3.5">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <p className="text-[12px] leading-5 text-desk-muted">
            扫码绑定后，你可以通过 QQ 私聊与 Kotana 对话，也可在人际关系中登记允许交流的联系人。二维码只在本机主界面显示。
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={onBind}
            className="inline-flex h-8 w-fit items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
          >
            <QrCode className="size-3.5" aria-hidden="true" />
            开始扫码绑定
          </button>
          <p className="text-[11.5px] leading-5 text-desk-muted">{qqStateText(qq)}</p>
        </div>

        {qq.state === "qr" ? (
          <div className="size-[168px] shrink-0 rounded-xl border border-desk-line bg-white p-2">
            {/* 通过 <img> data URL 隔离渲染 SVG，杜绝高权限 WebView 内执行任意脚本；白底保证深色主题下可扫码。 */}
            <img
              src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(qq.qrSvg)}`}
              alt="QQ 绑定二维码"
              className="size-full object-contain"
            />
          </div>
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
  return "发生了未知错误。重试一次；如果还不行，打开运行日志看看原因。";
}
