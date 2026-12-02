import { useEffect, useMemo, useState } from "react";
import { ChatDrawer } from "@/components/chat-drawer";
import { CollectorView } from "@/components/collector-view";
import { LogsView } from "@/components/logs-view";
import { MemoryView } from "@/components/memory-view";
import { OrdersView } from "@/components/orders-view";
import { OverviewView } from "@/components/overview-view";
import { Rail, type RailCounts } from "@/components/rail";
import { SettingsView } from "@/components/settings-view";
import { SoftwareView } from "@/components/software-view";
import { Topbar } from "@/components/topbar";
import { WhaleAvatar } from "@/components/whale-avatar";
import { createLauncherTransport } from "@/lib/launcher-transport";
import { buildOrders, summarizeDay } from "@/lib/orders";
import { callableItems } from "@/lib/software";
import { useKotanaSnapshot } from "@/lib/store";
import { useStore } from "@/lib/store-context";
import type { ViewName } from "@/lib/views";

/** 值班台外壳：顶栏、值房导航、只读视图与设置中心。 */
export function App() {
  const store = useStore();
  const snapshot = useKotanaSnapshot(store);
  const launcher = useMemo(() => createLauncherTransport(), []);
  const [view, setView] = useState<ViewName>("overview");
  const [chatOpen, setChatOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    void store.init();
  }, [store]);

  // 首次运行且尚未配置 Provider 时，直接进入设置中心。
  useEffect(() => {
    let active = true;

    launcher
      .status()
      .then((status) => {
        if (!active || status.configured) return;
        setView((current) => (current === "overview" ? "settings" : current));
      })
      .catch(() => {
        // 启动器未运行时保持普通视图，设置页会给出可读错误。
      });

    return () => {
      active = false;
    };
  }, [launcher]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setChatOpen((open) => !open);
      }
      if (event.key === "Escape") {
        setChatOpen(false);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const orders = useMemo(
    () => buildOrders(snapshot.tasks, snapshot.steward),
    [snapshot.tasks, snapshot.steward],
  );
  const stats = useMemo(() => summarizeDay(orders), [orders]);
  const selected =
    orders.find((order) => order.id === selectedId) ?? orders[0] ?? null;

  if (!snapshot.ready) {
    return <BootScreen error={snapshot.error} />;
  }

  const counts: RailCounts = {
    overview: null,
    orders: orders.length,
    memory: snapshot.memories.length,
    logs: snapshot.logs.length,
    collector: snapshot.collector?.todayTotal ?? null,
    software: snapshot.software ? callableItems(snapshot.software).length : null,
    settings: null,
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <Topbar
        provider={snapshot.provider}
        refreshing={snapshot.refreshing || snapshot.softwareScanning}
        onRefresh={() => void store.refreshAll()}
        onOpenChat={() => setChatOpen(true)}
      />

      {snapshot.error || snapshot.warnings.length > 0 ? (
        <div className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1 border-b border-desk-line bg-[#fdf8ee] px-5 py-1.5 text-[11px] text-desk-amber">
          <span className="font-semibold">部分数据读取失败</span>
          {snapshot.error ? <span className="text-desk-red">{snapshot.error}</span> : null}
          {snapshot.warnings.slice(0, 3).map((warning) => (
            <span key={warning}>{warning}</span>
          ))}
          {snapshot.warnings.length > 3 ? (
            <span>另有 {snapshot.warnings.length - 3} 条</span>
          ) : null}
        </div>
      ) : null}

      <div className="grid min-h-0 flex-1 grid-cols-[216px_minmax(0,1fr)] max-[1180px]:grid-cols-[190px_minmax(0,1fr)] max-[760px]:block max-[760px]:overflow-auto">
        <Rail view={view} counts={counts} onChange={setView} />

        <main className="min-w-0 overflow-auto px-6 py-5 max-[760px]:overflow-visible max-[760px]:px-3 max-[760px]:py-3.5">
          {view === "overview" ? (
            <OverviewView
              orders={orders}
              stats={stats}
              selectedId={selected?.id ?? null}
              onSelect={setSelectedId}
              logs={snapshot.logs}
              insight={snapshot.insight}
              collector={snapshot.collector}
              software={snapshot.software}
              softwareScanning={snapshot.softwareScanning}
              onScanSoftware={() => void store.scanSoftware()}
              onOpenView={setView}
            />
          ) : null}

          {view === "orders" ? (
            <OrdersView
              orders={orders}
              stats={stats}
              selectedId={selected?.id ?? null}
              onSelect={setSelectedId}
            />
          ) : null}

          {view === "logs" ? <LogsView logs={snapshot.logs} /> : null}

          {view === "memory" ? (
            <MemoryView
              memories={snapshot.memories}
              onSearch={(query) => store.searchMemories(query)}
            />
          ) : null}

          {view === "collector" ? (
            <CollectorView insight={snapshot.insight} collector={snapshot.collector} />
          ) : null}

          {view === "software" ? (
            <SoftwareView
              software={snapshot.software}
              scanning={snapshot.softwareScanning}
              onScan={() => void store.scanSoftware()}
            />
          ) : null}

          {view === "settings" ? <SettingsView /> : null}
        </main>
      </div>

      <ChatDrawer
        open={chatOpen}
        sessions={snapshot.sessions}
        onClose={() => setChatOpen(false)}
      />
    </div>
  );
}

/** 首轮连接 Runtime 时的等待页。 */
function BootScreen({ error }: { error: string | null }) {
  return (
    <main className="flex h-full items-center justify-center bg-background px-6">
      <section className="flex max-w-md flex-col items-center gap-3 text-center">
        <WhaleAvatar className="size-16" />
        <h1 className="text-[18px] font-semibold tracking-[-.01em]">
          {error ? "Kotana 连接失败" : "正在连接 Kotana…"}
        </h1>
        <p className={error ? "text-[12px] leading-6 text-desk-red" : "text-[12px] leading-6 text-desk-muted"}>
          {error ?? "正在读取任务、日志、采集与软件清单，请稍候。"}
        </p>
      </section>
    </main>
  );
}
