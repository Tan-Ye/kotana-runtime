import { useEffect, useState, type ReactNode } from "react";
import { Download, Loader2, RefreshCw, Trash2 } from "lucide-react";
import {
  EmptyState,
  NoticeBanner,
  PanelHead,
  StatusChip,
} from "@/components/desk-ui";
import { PageHeader } from "@/components/page-header";
import { formatDuration } from "@/lib/format";
import type {
  UsageAgentRow,
  UsageChannelRow,
  UsageCostView,
  UsageExportResult,
  UsageModelRow,
  UsagePricingUpdateInput,
  UsagePricingView,
  UsageSummaryView,
  UsageWindowView,
} from "@/lib/types";

/** 渠道中文名。 */
const CHANNEL_LABELS: Record<string, string> = {
  cli: "CLI",
  qq: "QQ",
  web: "值班台",
  system: "系统内部",
};

/** 成本与用量视图：只展示真实记录与用户显式配置的单价。 */
export function UsageView({
  usage,
  onRefresh,
  onExport,
  getPricing,
  updatePricing,
}: {
  usage: UsageSummaryView | null;
  onRefresh: () => Promise<void>;
  onExport: (days: number) => Promise<UsageExportResult>;
  getPricing: () => Promise<UsagePricingView>;
  updatePricing: (
    input: UsagePricingUpdateInput,
  ) => Promise<UsagePricingView>;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const [exportDays, setExportDays] = useState(7);
  const [exporting, setExporting] = useState(false);
  const [pricing, setPricing] = useState<UsagePricingView | null>(null);
  const [pricingDrafts, setPricingDrafts] = useState<
    Record<string, { input: string; output: string }>
  >({});
  const [currencyDraft, setCurrencyDraft] = useState("CNY");
  const [newModel, setNewModel] = useState({ name: "", input: "", output: "" });
  const [savingPricing, setSavingPricing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void onRefresh();
    void getPricing()
      .then((next) => {
        if (!active) return;
        setPricing(next);
        setPricingDrafts(draftsOf(next));
        setCurrencyDraft(next.currency);
      })
      .catch((error) => {
        if (active) setActionError(describe(error));
      });

    return () => {
      active = false;
    };
    // 只在进入页面时读一次；回调来自父组件，每次渲染都会重新创建。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function refresh(): Promise<void> {
    setRefreshing(true);
    setActionError(null);
    try {
      await onRefresh();
    } catch (error) {
      setActionError(describe(error));
    } finally {
      setRefreshing(false);
    }
  }

  async function exportUsage(): Promise<void> {
    setExporting(true);
    setActionError(null);

    try {
      const result = await onExport(exportDays);
      const blob = new Blob([result.content], {
        type: "application/x-ndjson",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = result.fileName;
      link.click();
      // 延迟释放对象 URL，避免下载流尚未读取就被回收。
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setNotice(`已导出 ${result.recordCount} 条记录：${result.fileName}`);
    } catch (error) {
      setActionError(describe(error));
    } finally {
      setExporting(false);
    }
  }

  async function savePricing(): Promise<void> {
    setSavingPricing(true);
    setActionError(null);

    try {
      const models: Record<
        string,
        { inputPerMillionTokens: number; outputPerMillionTokens: number }
      > = {};

      for (const [name, draft] of Object.entries(pricingDrafts)) {
        const input = Number(draft.input);
        const output = Number(draft.output);

        if (
          !Number.isFinite(input) ||
          input < 0 ||
          !Number.isFinite(output) ||
          output < 0
        ) {
          throw new Error(`模型「${name}」的单价必须填 0 或正数`);
        }

        models[name] = {
          inputPerMillionTokens: input,
          outputPerMillionTokens: output,
        };
      }

      const next = await updatePricing({
        currency: currencyDraft.trim() || "CNY",
        models,
      });
      setPricing(next);
      setPricingDrafts(draftsOf(next));
      setCurrencyDraft(next.currency);
      setNotice("单价已保存，摘要中的金额已按真实 token 重新计算。");
    } catch (error) {
      setActionError(describe(error));
    } finally {
      setSavingPricing(false);
    }
  }

  function addPricingModel(): void {
    const name = newModel.name.trim();

    if (!name) {
      setActionError("先填模型名，再添加单价。");
      return;
    }

    setPricingDrafts((current) => ({
      ...current,
      [name]: { input: newModel.input, output: newModel.output },
    }));
    setNewModel({ name: "", input: "", output: "" });
  }

  return (
    <section className="flex min-h-full flex-col">
      <PageHeader
        group="系统"
        title="成本与用量"
        summary="每次模型调用与派活都按真实记录统计；模型服务没返回 token 用量时不估算，金额只按你配置的单价计算。"
        status={
          usage ? (
            <>
              <StatusChip tone="neutral">
                今日调用 {usage.today.totals.modelCalls.toLocaleString("zh-CN")} 次
              </StatusChip>
              <StatusChip tone="neutral">
                今日 token {formatTokens(usage.today.totals.totalTokens)}
              </StatusChip>
              <StatusChip
                tone={
                  usage.today.cost.incomplete ||
                  usage.today.cost.unpricedModels.length > 0
                    ? "warn"
                    : usage.today.cost.available
                      ? "ok"
                      : "neutral"
                }
              >
                今日费用 {formatCost(usage.today.cost)}
              </StatusChip>
              {usage.pricing.unpricedModels.length > 0 ? (
                <StatusChip tone="warn">
                  {usage.pricing.unpricedModels.length} 个模型未配单价
                </StatusChip>
              ) : null}
            </>
          ) : (
            <StatusChip tone="neutral">还没有用量记录</StatusChip>
          )
        }
        actions={
          <>
            <select
              aria-label="导出天数"
              value={exportDays}
              onChange={(event) => setExportDays(Number(event.target.value))}
              className="h-8 rounded-xl border border-desk-line bg-desk-surface px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
            >
              <option value={7}>近 7 天</option>
              <option value={30}>近 30 天</option>
            </select>
            <button
              type="button"
              onClick={() => void exportUsage()}
              disabled={exporting}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
            >
              {exporting ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="size-3.5" aria-hidden="true" />
              )}
              导出
            </button>
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={refreshing}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-teal bg-desk-teal-soft px-3 text-[12px] font-semibold text-desk-teal transition-colors hover:bg-desk-teal hover:text-white disabled:opacity-50"
            >
              {refreshing ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="size-3.5" aria-hidden="true" />
              )}
              刷新
            </button>
          </>
        }
        meta={
          usage ? (
            <>
              <span>
                近 7 天调用{" "}
                {usage.last7Days.totals.modelCalls.toLocaleString("zh-CN")} 次
              </span>
              <span>
                近 7 天 token {formatTokens(usage.last7Days.totals.totalTokens)}
              </span>
              {usage.pricing.currency ? (
                <span>币种 {usage.pricing.currency}</span>
              ) : null}
            </>
          ) : undefined
        }
      />

      {actionError ? <NoticeBanner tone="error">{actionError}</NoticeBanner> : null}
      {notice ? <NoticeBanner tone="success">{notice}</NoticeBanner> : null}

      {usage === null ? (
        <div
          className="flex flex-1 items-center justify-center rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <EmptyState
            title="还没有用量记录"
            hint="发起一次对话或派一次活，这里就会显示真实的调用次数、token 与执行者分布。"
          />
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <WindowCard title="今日" window={usage.today} />
            <WindowCard title="近 7 天" window={usage.last7Days} />
          </div>

          <section
            className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
            style={{ boxShadow: "var(--k-shadow-sm)" }}
          >
            <PanelHead
              title="按渠道"
              hint="模型调用次数与 token；「缺少用量」表示模型服务没有返回 token"
            />
            {usage.last7Days.byChannel.length === 0 ? (
              <EmptyState
                title="近 7 天没有模型调用"
                hint="发起一次对话后，这里会按渠道统计。"
              />
            ) : (
              <ChannelTable rows={usage.last7Days.byChannel} />
            )}
          </section>

          <section
            className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
            style={{ boxShadow: "var(--k-shadow-sm)" }}
          >
            <PanelHead title="按模型" hint="模型单价来自下方配置；没有单价时费用留空" />
            {usage.last7Days.byModel.length === 0 ? (
              <EmptyState
                title="近 7 天没有模型调用"
                hint="发起一次对话后，这里会按模型统计。"
              />
            ) : (
              <ModelTable
                rows={usage.last7Days.byModel}
                currency={usage.pricing.currency}
              />
            )}
          </section>

          <section
            className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
            style={{ boxShadow: "var(--k-shadow-sm)" }}
          >
            <PanelHead title="按执行者" hint="派活次数、耗时与改用备用执行者的次数" />
            {usage.last7Days.byAgent.length === 0 ? (
              <EmptyState
                title="近 7 天没有工单"
                hint="派一次活后，这里会出现执行者统计。"
              />
            ) : (
              <AgentTable rows={usage.last7Days.byAgent} />
            )}
          </section>

          <PricingPanel
            pricing={pricing}
            drafts={pricingDrafts}
            currency={currencyDraft}
            newModel={newModel}
            saving={savingPricing}
            onChangeCurrency={setCurrencyDraft}
            onChangeDraft={(name, field, value) =>
              setPricingDrafts((current) => ({
                ...current,
                [name]: { ...current[name]!, [field]: value },
              }))
            }
            onRemove={(name) =>
              setPricingDrafts((current) => {
                const next = { ...current };
                delete next[name];
                return next;
              })
            }
            onChangeNewModel={setNewModel}
            onAdd={addPricingModel}
            onSave={() => void savePricing()}
          />
        </div>
      )}
    </section>
  );
}

/** 单个统计窗口的摘要卡。 */
function WindowCard({
  title,
  window,
}: {
  title: string;
  window: UsageWindowView;
}) {
  const { totals, cost } = window;

  return (
    <section
      className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
      style={{ boxShadow: "var(--k-shadow-sm)" }}
    >
      <PanelHead title={title} hint={windowLabel(window)} />
      <div className="grid grid-cols-2 gap-px bg-desk-line sm:grid-cols-4">
        <Metric label="模型调用" value={`${totals.modelCalls} 次`} />
        <Metric label="token 总量" value={formatTokens(totals.totalTokens)} />
        <Metric label="派活" value={`${totals.dispatches} 次`} />
        <Metric
          label="改用备用执行者"
          value={`${totals.degradedDispatches} 次`}
          tone={totals.degradedDispatches > 0 ? "warn" : undefined}
        />
      </div>
      <div className="border-t border-desk-line px-4 py-3">
        <CostLine cost={cost} />
        {totals.unknownUsageCalls > 0 || totals.partialUsageCalls > 0 ? (
          <p className="mt-1 text-[11.5px] text-desk-amber">
            {totals.unknownUsageCalls} 次没有用量记录，{totals.partialUsageCalls}{" "}
            次用量不完整；这些调用不计入 token 总量。
          </p>
        ) : null}
      </div>
    </section>
  );
}

/** 费用行；金额不可用时说明原因，不显示估算值。 */
function CostLine({ cost }: { cost: UsageCostView }) {
  if (cost.available && cost.amount !== null) {
    return (
      <p className="text-[12.5px] text-desk-ink">
        费用{" "}
        <b className="font-mono text-[14px]">
          {formatAmount(cost.amount, cost.currency)}
        </b>
      </p>
    );
  }

  const empty = /还没有用量记录/.test(cost.reason ?? "");

  return (
    <p
      className={
        empty
          ? "text-[12px] leading-5 text-desk-muted"
          : "text-[12px] leading-5 text-desk-amber"
      }
    >
      {empty
        ? "还没有用量记录；发起一次对话后这里会按单价显示金额。"
        : `算不出金额：${cost.reason ?? "没有配置单价，或用量记录不完整"}。在下方补齐单价即可显示。`}
    </p>
  );
}

function ChannelTable({ rows }: { rows: readonly UsageChannelRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[520px] border-collapse text-[12px]">
        <thead>
          <tr className="border-b border-desk-line bg-desk-surface-3 text-left text-[11px] text-desk-muted">
            <Th>渠道</Th>
            <Th right>调用</Th>
            <Th right>输入 token</Th>
            <Th right>输出 token</Th>
            <Th right>总 token</Th>
            <Th right>缺少用量</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.channel}
              className="border-b border-desk-line/70 transition-colors last:border-b-0 hover:bg-desk-surface-2"
            >
              <Td>{CHANNEL_LABELS[row.channel] ?? row.channel}</Td>
              <Td right>{row.calls}</Td>
              <Td right>{formatTokens(row.promptTokens)}</Td>
              <Td right>{formatTokens(row.completionTokens)}</Td>
              <Td right>{formatTokens(row.totalTokens)}</Td>
              <Td right tone={row.unknownUsageCalls > 0 ? "warn" : undefined}>
                {row.unknownUsageCalls}
              </Td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ModelTable({
  rows,
  currency,
}: {
  rows: readonly UsageModelRow[];
  currency: string | null;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] border-collapse text-[12px]">
        <thead>
          <tr className="border-b border-desk-line bg-desk-surface-3 text-left text-[11px] text-desk-muted">
            <Th>模型</Th>
            <Th right>调用</Th>
            <Th right>输入 token</Th>
            <Th right>输出 token</Th>
            <Th right>总 token</Th>
            <Th right>缺少用量</Th>
            <Th right>费用</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.model}
              className="border-b border-desk-line/70 transition-colors last:border-b-0 hover:bg-desk-surface-2"
            >
              <Td>{row.model}</Td>
              <Td right>{row.calls}</Td>
              <Td right>{formatTokens(row.promptTokens)}</Td>
              <Td right>{formatTokens(row.completionTokens)}</Td>
              <Td right>{formatTokens(row.totalTokens)}</Td>
              <Td right tone={row.unknownUsageCalls > 0 ? "warn" : undefined}>
                {row.unknownUsageCalls}
              </Td>
              <Td right>
                {row.cost === null ? "—" : formatAmount(row.cost, currency)}
              </Td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AgentTable({ rows }: { rows: readonly UsageAgentRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] border-collapse text-[12px]">
        <thead>
          <tr className="border-b border-desk-line bg-desk-surface-3 text-left text-[11px] text-desk-muted">
            <Th>执行者</Th>
            <Th right>派活</Th>
            <Th right>总耗时</Th>
            <Th right>完成</Th>
            <Th right>失败</Th>
            <Th right>改用备用</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.agentId}
              className="border-b border-desk-line/70 transition-colors last:border-b-0 hover:bg-desk-surface-2"
            >
              <Td>
                {row.agentName ?? row.agentId}
                {row.agentName ? (
                  <span className="ml-1.5 font-mono text-[10.5px] text-desk-muted">
                    {row.agentId}
                  </span>
                ) : null}
              </Td>
              <Td right>{row.dispatches}</Td>
              <Td right>{formatDuration(row.durationMs)}</Td>
              <Td right>{row.completed}</Td>
              <Td right tone={row.failed > 0 ? "warn" : undefined}>
                {row.failed}
              </Td>
              <Td right tone={row.degradedDispatches > 0 ? "warn" : undefined}>
                {row.degradedDispatches}
              </Td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 单价配置面板；只写用户显式输入的数字。 */
function PricingPanel({
  pricing,
  drafts,
  currency,
  newModel,
  saving,
  onChangeCurrency,
  onChangeDraft,
  onRemove,
  onChangeNewModel,
  onAdd,
  onSave,
}: {
  pricing: UsagePricingView | null;
  drafts: Record<string, { input: string; output: string }>;
  currency: string;
  newModel: { name: string; input: string; output: string };
  saving: boolean;
  onChangeCurrency: (value: string) => void;
  onChangeDraft: (name: string, field: "input" | "output", value: string) => void;
  onRemove: (name: string) => void;
  onChangeNewModel: (value: { name: string; input: string; output: string }) => void;
  onAdd: () => void;
  onSave: () => void;
}) {
  const entries = Object.entries(drafts);

  return (
    <section
      className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
      style={{ boxShadow: "var(--k-shadow-sm)" }}
    >
      <PanelHead
        title="模型单价"
        hint="按每百万 token 计价；未配置单价的模型不会给金额"
        right={
          <button
            type="button"
            onClick={onSave}
            disabled={saving}
            className="rounded-lg border border-desk-teal bg-desk-teal-soft px-2.5 py-1 text-[11px] font-semibold text-desk-teal transition-colors hover:bg-desk-teal hover:text-white disabled:opacity-50"
          >
            {saving ? "保存中…" : "保存单价"}
          </button>
        }
      />
      <div className="flex flex-wrap items-end gap-3 border-b border-desk-line px-4 py-3 text-[11.5px]">
        <label className="flex flex-col gap-1 text-desk-muted">
          币种
          <input
            value={currency}
            onChange={(event) => onChangeCurrency(event.target.value)}
            className="h-8 w-24 rounded-xl border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[11.5px] text-desk-ink outline-none focus:border-desk-teal focus:bg-desk-surface"
          />
        </label>
        <span className="pb-1.5 text-[11.5px] text-desk-muted">
          {pricing === null
            ? "单价读取中…"
            : `当前已配置 ${Object.keys(pricing.models).length} 个模型`}
        </span>
      </div>

      <div className="divide-y divide-desk-line/70">
        {entries.length === 0 ? (
          <p className="px-4 py-3.5 text-[12px] text-desk-muted">
            还没有配置模型单价；只展示 token 与次数，不展示金额。在下方填好单价并保存即可。
          </p>
        ) : (
          entries.map(([name, draft]) => (
            <div
              key={name}
              className="flex flex-wrap items-end gap-2.5 px-4 py-2.5"
            >
              <span className="min-w-[160px] flex-1 font-mono text-[12px] font-medium text-desk-ink">
                {name}
              </span>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-desk-muted">
                输入 / 百万
                <input
                  inputMode="decimal"
                  value={draft.input}
                  onChange={(event) =>
                    onChangeDraft(name, "input", event.target.value)
                  }
                  className="h-8 w-24 rounded-xl border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[11.5px] text-desk-ink outline-none focus:border-desk-teal focus:bg-desk-surface"
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[10.5px] text-desk-muted">
                输出 / 百万
                <input
                  inputMode="decimal"
                  value={draft.output}
                  onChange={(event) =>
                    onChangeDraft(name, "output", event.target.value)
                  }
                  className="h-8 w-24 rounded-xl border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[11.5px] text-desk-ink outline-none focus:border-desk-teal focus:bg-desk-surface"
                />
              </label>
              <button
                type="button"
                aria-label={`删除 ${name} 的单价`}
                onClick={() => onRemove(name)}
                className="mb-0.5 grid size-8 place-items-center rounded-xl border border-desk-line bg-desk-surface text-desk-muted transition-colors hover:border-desk-red hover:text-desk-red"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          ))
        )}
      </div>

      <div className="flex flex-wrap items-end gap-2.5 border-t border-desk-line bg-desk-surface-2/50 px-4 py-3">
        <label className="flex flex-col gap-0.5 text-[10.5px] text-desk-muted">
          模型名
          <input
            value={newModel.name}
            onChange={(event) =>
              onChangeNewModel({ ...newModel, name: event.target.value })
            }
            placeholder="deepseek-chat"
            className="h-8 w-44 rounded-xl border border-desk-line bg-desk-surface px-2.5 font-mono text-[11.5px] text-desk-ink outline-none placeholder:text-desk-muted focus:border-desk-teal"
          />
        </label>
        <label className="flex flex-col gap-0.5 text-[10.5px] text-desk-muted">
          输入 / 百万
          <input
            inputMode="decimal"
            value={newModel.input}
            onChange={(event) =>
              onChangeNewModel({ ...newModel, input: event.target.value })
            }
            className="h-8 w-24 rounded-xl border border-desk-line bg-desk-surface px-2.5 font-mono text-[11.5px] text-desk-ink outline-none focus:border-desk-teal"
          />
        </label>
        <label className="flex flex-col gap-0.5 text-[10.5px] text-desk-muted">
          输出 / 百万
          <input
            inputMode="decimal"
            value={newModel.output}
            onChange={(event) =>
              onChangeNewModel({ ...newModel, output: event.target.value })
            }
            className="h-8 w-24 rounded-xl border border-desk-line bg-desk-surface px-2.5 font-mono text-[11.5px] text-desk-ink outline-none focus:border-desk-teal"
          />
        </label>
        <button
          type="button"
          onClick={onAdd}
          className="h-8 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal"
        >
          添加模型
        </button>
      </div>
    </section>
  );
}

function Metric({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "warn";
}) {
  return (
    <div className="bg-desk-surface px-4 py-3">
      <p className="text-[11px] text-desk-muted">{label}</p>
      <p
        className={
          tone === "warn"
            ? "mt-0.5 font-mono text-[14px] font-semibold text-desk-amber"
            : "mt-0.5 font-mono text-[14px] font-semibold text-desk-ink"
        }
      >
        {value}
      </p>
    </div>
  );
}

function Th({
  children,
  right,
}: {
  children: string;
  right?: boolean;
}) {
  return (
    <th
      className={
        right
          ? "px-4 py-2 text-right font-medium"
          : "px-4 py-2 font-medium"
      }
    >
      {children}
    </th>
  );
}

function Td({
  children,
  right,
  tone,
}: {
  children: ReactNode;
  right?: boolean;
  tone?: "warn";
}) {
  return (
    <td
      className={[
        "px-4 py-2 text-desk-ink-2",
        right ? "text-right font-mono" : "",
        tone === "warn" ? "text-desk-amber" : "",
      ].join(" ")}
    >
      {children}
    </td>
  );
}

function draftsOf(
  pricing: UsagePricingView,
): Record<string, { input: string; output: string }> {
  return Object.fromEntries(
    Object.entries(pricing.models).map(([name, price]) => [
      name,
      {
        input: String(price.inputPerMillionTokens),
        output: String(price.outputPerMillionTokens),
      },
    ]),
  );
}

function windowLabel(window: UsageWindowView): string {
  const from = new Date(window.from);
  const to = new Date(window.to);
  const format = (date: Date) =>
    `${date.getMonth() + 1}-${String(date.getDate()).padStart(2, "0")}`;
  return `${format(from)} 至 ${format(to)}`;
}

/** 大数字压缩显示；tooltip 仍可看到真实值。 */
function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

function formatAmount(amount: number, currency: string | null): string {
  const symbol =
    currency === "CNY" ? "¥" : currency === "USD" ? "$" : currency ?? "";
  return `${symbol}${amount.toFixed(6).replace(/\.?0+$/u, "")}`;
}

/** 费用状态：可用、部分缺用量、未配置单价或还没有记录。 */
function formatCost(cost: UsageCostView): string {
  if (cost.available && cost.amount !== null) {
    return formatAmount(cost.amount, cost.currency);
  }
  if (/还没有用量记录/.test(cost.reason ?? "")) return "还没有记录";
  if (cost.incomplete) return "缺少用量";
  return "未配置单价";
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
