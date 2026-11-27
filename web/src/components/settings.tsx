import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Bot,
  ListTodo,
  NotebookPen,
  Plug,
  ScrollText,
  Settings2,
  Sparkles,
  X,
} from "lucide-react";
import type { ComponentType } from "react";
import { Textarea } from "@/components/ui/textarea";
import {
  formatClock,
  formatDateTime,
  memoryTypeLabel,
  modeLabel,
  taskStatusLabel,
} from "@/lib/format";
import { useKotanaSnapshot, type SettingsSection } from "@/lib/store";
import { useStore } from "@/lib/store-context";
import { readAutostart, setAutostart } from "@/lib/autostart";
import type { PetUpdateInfo } from "../../../src/ports/pet-updater.js";
import type { McpServerStatusView } from "../../../src/application/mcp-service.js";
import { PetSettingsCard } from "@/components/pet-settings-card";
import { PERSONAS, resolvePersona } from "@/lib/persona";
import { cn } from "@/lib/utils";
import type { Memory, MemoryType } from "../../../src/domain/memory.js";
import type { RunLogEvent } from "../../../src/domain/run-log.js";
import type { CreateSkillInput } from "../../../src/domain/skill.js";
import type { TaskStatus } from "../../../src/domain/task.js";

/** 设置面板的分区顺序与图标。 */
const SECTIONS: ReadonlyArray<{
  readonly id: SettingsSection;
  readonly label: string;
  readonly icon: ComponentType<{ readonly className?: string }>;
}> = [
  { id: "tasks", label: "任务", icon: ListTodo },
  { id: "memory", label: "记忆", icon: NotebookPen },
  { id: "skills", label: "技能", icon: Sparkles },
  { id: "mcp", label: "MCP", icon: Plug },
  { id: "logs", label: "日志", icon: ScrollText },
  { id: "pet", label: "桌宠", icon: Bot },
  { id: "settings", label: "设置", icon: Settings2 },
];

/**
 * 设置面板。
 * 记忆、任务、技能、日志这些「工作台」内容不再占右侧一栏，
 * 统一收进左下角的设置入口，主界面只留给对话。
 */
export function SettingsDialog() {
  const store = useStore();
  const snapshot = useKotanaSnapshot(store);
  const open = snapshot.settingsOpen;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") store.closeSettings();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, store]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="关闭设置"
        className="absolute inset-0 cursor-default bg-foreground/25"
        onClick={() => store.closeSettings()}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        className="relative flex h-[min(640px,86vh)] w-full max-w-[860px] overflow-hidden rounded-xl border border-border bg-card shadow-xl"
      >
        <nav className="flex w-[168px] shrink-0 flex-col gap-0.5 border-r border-border bg-secondary/40 p-2.5">
          <p className="px-2 pt-1 pb-2 text-[12px] font-medium text-muted-foreground">
            工作台
          </p>
          {SECTIONS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => store.setSettingsSection(item.id)}
              data-active={item.id === snapshot.settingsSection ? "true" : "false"}
              className={cn(
                "flex items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] transition-colors",
                "hover:bg-secondary/70 data-[active=true]:bg-accent data-[active=true]:font-medium data-[active=true]:text-accent-foreground",
              )}
            >
              <item.icon className="size-4 shrink-0" />
              {item.label}
            </button>
          ))}
          <p className="mt-auto px-2 text-[12px] leading-5 text-muted-foreground">
            {modeLabel(snapshot.runtimeMode)} · 仅本机
          </p>
        </nav>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex items-center justify-between border-b border-border px-5 py-3">
            <h2 className="text-sm font-semibold">
              {SECTIONS.find((item) => item.id === snapshot.settingsSection)?.label}
            </h2>
            <button
              type="button"
              aria-label="关闭设置"
              onClick={() => store.closeSettings()}
              className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <X className="size-4" />
            </button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {snapshot.settingsSection === "tasks" ? <TasksPanel /> : null}
            {snapshot.settingsSection === "memory" ? <MemoryPanel /> : null}
            {snapshot.settingsSection === "skills" ? <SkillsPanel /> : null}
            {snapshot.settingsSection === "mcp" ? <McpPanel /> : null}
            {snapshot.settingsSection === "logs" ? <LogsPanel /> : null}
            {snapshot.settingsSection === "pet" ? <PetPanel /> : null}
            {snapshot.settingsSection === "settings" ? <SettingsPanel /> : null}
          </div>
        </div>
      </div>
    </div>
  );
}

/** 任务面板。 */
function TasksPanel() {
  const store = useStore();
  const snapshot = useKotanaSnapshot(store);
  const [title, setTitle] = useState("");
  const [pausingId, setPausingId] = useState<string | null>(null);
  const [checkpoint, setCheckpoint] = useState("");

  const submit = () => {
    const text = title.trim();
    if (!text) return;
    setTitle("");
    void store.createTask(text);
  };

  const confirmPause = (taskId: string) => {
    const text = checkpoint.trim();
    setPausingId(null);
    setCheckpoint("");
    void store.taskAction(taskId, "pause", text || undefined);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-2">
        <Input
          value={title}
          placeholder="新任务标题"
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) submit();
          }}
        />
        <Button size="sm" onClick={submit} disabled={title.trim().length === 0}>
          添加
        </Button>
      </div>

      {snapshot.tasks.length === 0 ? (
        <Hint text="还没有任务。把要做的事写成任务，之后可以暂停、继续，进度会留在本地文件里。" />
      ) : (
        <ul className="flex flex-col gap-2">
          {snapshot.tasks.map((task) => (
            <li
              key={task.id}
              className="rounded-lg border border-border bg-card px-3 py-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium">{task.title}</p>
                  {task.description ? (
                    <p className="mt-0.5 line-clamp-2 text-[12px] leading-5 text-muted-foreground">
                      {task.description}
                    </p>
                  ) : null}
                </div>
                <Badge tone={taskTone(task.status)}>
                  {taskStatusLabel(task.status)}
                </Badge>
              </div>
              <div className="mt-2 flex items-center gap-2">
                {task.status === "pending" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void store.taskAction(task.id, "start")}
                  >
                    开始
                  </Button>
                ) : null}
                {task.status === "running" && pausingId !== task.id ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setPausingId(task.id);
                      setCheckpoint("");
                    }}
                  >
                    暂停
                  </Button>
                ) : null}
                {task.status === "paused" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void store.taskAction(task.id, "resume")}
                  >
                    恢复
                  </Button>
                ) : null}
                <span className="font-mono text-[12px] text-muted-foreground">
                  {formatDateTime(task.updatedAt)}
                </span>
              </div>

              {pausingId === task.id ? (
                <div className="mt-2 flex flex-col gap-2 rounded-md bg-secondary/60 px-2.5 py-2">
                  <Input
                    autoFocus
                    value={checkpoint}
                    placeholder="停在哪了（可选）：做到哪一步、下一步做什么"
                    onChange={(event) => setCheckpoint(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                        confirmPause(task.id);
                      }
                      if (event.key === "Escape") setPausingId(null);
                    }}
                  />
                  <div className="flex items-center gap-2">
                    <Button size="sm" onClick={() => confirmPause(task.id)}>
                      确认暂停
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setPausingId(null)}
                    >
                      取消
                    </Button>
                  </div>
                </div>
              ) : task.checkpoint ? (
                <p className="mt-2 rounded-md bg-secondary/50 px-2.5 py-2 text-[12px] leading-5 text-muted-foreground">
                  <span className="text-foreground">上次停在这里：</span>
                  {task.checkpoint.summary}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 记忆面板。 */
function MemoryPanel() {
  const store = useStore();
  const snapshot = useKotanaSnapshot(store);
  const [draft, setDraft] = useState("");
  const [type, setType] = useState<MemoryType>("note");
  const [query, setQuery] = useState("");

  const write = () => {
    const content = draft.trim();
    if (!content) return;
    setDraft("");
    void store.createMemory(content, type);
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void store.searchMemories(query);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [query, store]);

  return (
    <div className="flex flex-col gap-3">
      <Input
        value={query}
        placeholder="搜索记忆内容"
        onChange={(event) => setQuery(event.target.value)}
      />

      <div className="rounded-lg border border-border bg-card p-2.5">
        <Textarea
          rows={3}
          value={draft}
          placeholder="写一条值得长期记住的事"
          className="border-0 bg-transparent p-1 shadow-none focus-visible:ring-0"
          onChange={(event) => setDraft(event.target.value)}
        />
        <div className="mt-1 flex items-center justify-between gap-2">
          <select
            value={type}
            className="h-8 rounded-md border border-input bg-card px-2 text-[13px] text-foreground outline-none"
            onChange={(event) => setType(event.target.value as MemoryType)}
          >
            {(["note", "fact", "preference", "instruction", "event"] as const).map(
              (item) => (
                <option key={item} value={item}>
                  {memoryTypeLabel(item)}
                </option>
              ),
            )}
          </select>
          <Button size="sm" onClick={write} disabled={draft.trim().length === 0}>
            写入
          </Button>
        </div>
      </div>

      {snapshot.memories.length === 0 ? (
        <Hint text="没有匹配的记忆。写入的内容会以纯文本文件保存在数据目录里。" />
      ) : (
        <ul className="flex flex-col gap-2">
          {snapshot.memories.map((memory) => (
            <li
              key={memory.id}
              className="rounded-lg border border-border bg-card px-3 py-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <Badge tone={memory.status === "archived" ? "neutral" : "accent"}>
                  {memoryTypeLabel(memory.type)}
                </Badge>
                <span className="font-mono text-[12px] text-muted-foreground">
                  {formatDateTime(memory.createdAt)}
                </span>
              </div>
              <p className="mt-1.5 whitespace-pre-wrap break-words text-[13px] leading-5">
                {memory.content}
              </p>
              {memory.tags?.length ? (
                <p className="mt-1 font-mono text-[12px] text-muted-foreground">
                  {memory.tags.map((tag) => `#${tag}`).join(" ")}
                </p>
              ) : null}
              {memory.status === "active" ? (
                <Button
                  size="sm"
                  variant="quiet"
                  className="mt-1 -ml-2"
                  onClick={() => void store.archiveMemory(memory.id)}
                >
                  归档
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 技能面板：本地技能文件的增删与查看。 */
function SkillsPanel() {
  const store = useStore();
  const snapshot = useKotanaSnapshot(store);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");

  const submit = () => {
    const skillName = name.trim();
    if (!skillName) return;

    const input: CreateSkillInput = {
      name: skillName,
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
      modes: ["leisure"],
    };

    setName("");
    setDescription("");
    setInstructions("");
    void store.createSkill(input);
  };

  return (
    <div className="flex flex-col gap-3">
      <Hint text="技能是写进系统提示的本地指令文件，保存在数据目录的 skills/ 目录下；删掉文件即停用。" />

      <div className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3">
        <Input
          value={name}
          placeholder="技能名称，例如「读代码」"
          onChange={(event) => setName(event.target.value)}
        />
        <Input
          value={description}
          placeholder="一句话说明（可选）"
          onChange={(event) => setDescription(event.target.value)}
        />
        <Textarea
          value={instructions}
          placeholder="指令正文，例如「先看目录结构，再读入口文件，不要一次读太多。」"
          rows={4}
          className="min-h-20 resize-y"
          onChange={(event) => setInstructions(event.target.value)}
        />
        <p className="text-[12px] leading-5 text-muted-foreground">
          技能只对休闲模式生效；工作模式等任务流程稳定后再开放。
        </p>
        <Button size="sm" onClick={submit} disabled={name.trim().length === 0}>
          添加技能
        </Button>
      </div>

      {snapshot.skills.length === 0 ? (
        <p className="px-1 text-[12px] text-muted-foreground">还没有本地技能。</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {snapshot.skills.map((skill) => (
            <li
              key={skill.name}
              className="rounded-lg border border-border bg-card px-3 py-2.5"
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[13px] font-medium">{skill.name}</span>
                <span className="font-mono text-[12px] text-muted-foreground">
                  {skill.modes?.length
                    ? skill.modes.map(modeLabel).join(" / ")
                    : "全部模式"}
                </span>
              </div>
              {skill.description ? (
                <p className="mt-1 text-[12px] leading-5 text-muted-foreground">
                  {skill.description}
                </p>
              ) : null}
              {skill.instructions ? (
                <p className="mt-1 line-clamp-3 text-[12px] leading-5 text-muted-foreground/90">
                  {skill.instructions}
                </p>
              ) : null}
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="font-mono text-[12px] text-muted-foreground">
                  {skill.tools.length > 0 ? `${skill.tools.length} 个工具` : "仅提示"}
                </span>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => void store.removeSkill(skill.name)}
                >
                  删除
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** MCP 面板：服务器状态、启停与 JSON 配置编辑。 */
function McpPanel() {
  const store = useStore();
  const snapshot = useKotanaSnapshot(store);
  const [draft, setDraft] = useState<string | null>(null);

  // 配置读取完成后填入编辑框；保存成功后回到 store 里的规范化内容。
  useEffect(() => {
    if (draft === null && snapshot.mcpConfigText) {
      setDraft(snapshot.mcpConfigText);
    }
  }, [draft, snapshot.mcpConfigText]);

  const text = draft ?? snapshot.mcpConfigText;

  const save = () => {
    void store.saveMcpConfigText(text).then((ok) => {
      if (ok) setDraft(null);
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <p className="text-[12px] leading-5 text-muted-foreground">
          连接过程在后台进行，不阻塞启动。工具统一按{" "}
          <code className="font-mono">mcp__服务器__工具</code> 命名；
          权限按服务器白名单过滤，默认只放行 safe。
        </p>
        <Button
          size="sm"
          variant="outline"
          disabled={snapshot.mcpBusy}
          onClick={() => void store.refreshMcp()}
        >
          {snapshot.mcpBusy ? "处理中" : "刷新"}
        </Button>
      </div>

      {snapshot.mcpServers.length === 0 ? (
        <Hint text="还没有 MCP 服务器。在下方 JSON 里添加一条，保存后会自动连接。" />
      ) : (
        <ul className="flex flex-col gap-2">
          {snapshot.mcpServers.map((server) => (
            <li
              key={server.id}
              className="rounded-lg border border-border bg-card px-3 py-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-[13px] font-medium">
                  {server.id}
                </span>
                <Badge tone={mcpTone(server)}>{mcpStateLabel(server)}</Badge>
              </div>
              <p
                className="mt-1 truncate font-mono text-[12px] text-muted-foreground"
                title={server.target}
              >
                {server.transport} · {server.target}
              </p>
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="font-mono text-[12px] text-muted-foreground">
                  {server.enabled
                    ? `${server.toolCount} 个工具${
                        server.skippedToolCount > 0
                          ? ` · 跳过 ${server.skippedToolCount}`
                          : ""
                      }`
                    : "未启用"}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={snapshot.mcpBusy}
                    onClick={() =>
                      void store.setMcpServerEnabled(server.id, !server.enabled)
                    }
                  >
                    {server.enabled ? "停用" : "启用"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={snapshot.mcpBusy || !server.enabled}
                    onClick={() => void store.restartMcpServer(server.id)}
                  >
                    重启
                  </Button>
                </div>
              </div>
              {server.message ? (
                <p className="mt-1.5 break-words rounded-md bg-secondary/60 px-2.5 py-1.5 text-[12px] leading-5 text-muted-foreground">
                  {server.message}
                </p>
              ) : null}
              {server.tools.length > 0 ? (
                <p className="mt-1.5 break-words font-mono text-[12px] leading-5 text-muted-foreground/90">
                  {server.tools.map((tool) => tool.name).join(" · ")}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[13px] font-medium">服务器配置</p>
          <span className="font-mono text-[12px] text-muted-foreground">
            mcp/servers.json
          </span>
        </div>
        <Textarea
          value={text}
          rows={12}
          spellCheck={false}
          className="min-h-48 resize-y font-mono text-[12px]"
          placeholder={`{\n  "mcpServers": {\n    "playwright": {\n      "command": "pnpm",\n      "args": ["dlx", "@playwright/mcp@latest"]\n    }\n  }\n}`}
          onChange={(event) => setDraft(event.target.value)}
        />
        <div className="flex items-center justify-between gap-2">
          <p className="text-[12px] leading-5 text-muted-foreground">
            支持 mcpServers 映射、服务器数组或 {"{ servers: [...] }"} 三种写法；保存后会断开旧连接并按新配置重连。
          </p>
          <Button size="sm" disabled={snapshot.mcpBusy} onClick={save}>
            {snapshot.mcpBusy ? "保存中" : "保存并重连"}
          </Button>
        </div>
      </div>

      <p className="px-1 text-[12px] leading-5 text-muted-foreground">
        配置文件默认在数据目录的{" "}
        <code className="font-mono">mcp/servers.json</code>，可用环境变量{" "}
        <code className="font-mono">KOTANA_MCP_CONFIG</code> 指向别处。
      </p>
    </div>
  );
}

/** MCP 服务器状态对应的徽章颜色。 */
function mcpTone(server: McpServerStatusView) {
  if (server.state === "connected") return "success" as const;
  if (server.state === "connecting") return "running" as const;
  if (server.state === "failed") return "danger" as const;
  return "neutral" as const;
}

/** MCP 服务器状态文案。 */
function mcpStateLabel(server: McpServerStatusView): string {
  switch (server.state) {
    case "connected":
      return "已连接";
    case "connecting":
      return "连接中";
    case "failed":
      return "连接失败";
    case "disabled":
      return "已停用";
    default:
      return "待连接";
  }
}


/** 更新状态的文案。 */
function updateSummary(info: PetUpdateInfo | null, updating: boolean): string {
  if (updating) return "正在下载并安装（约 200 MB），请保持窗口打开…";
  if (info === null) return "还没检查过更新。上游版本来自 GitHub Releases。";
  if (info.needsUpdate) return `当前 ${info.current}，可更新到 ${info.latest}。`;
  return `当前 ${info.current}，已是最新版本。`;
}

/** 外部桌宠面板：启停 dsh-pet 并验证桥接。 */
function PetPanel() {
  const store = useStore();
  const snapshot = useKotanaSnapshot(store);
  const pet = snapshot.pet;
  const [line, setLine] = useState("今天也辛苦了，先喝口水吧。");

  const status =
    pet === null
      ? "读取中…"
      : pet.running
        ? pet.port === null
          ? "运行中（加载中）"
          : `运行中（端口 ${pet.port}）`
        : pet.configured
          ? "未运行"
          : "未配置";

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border bg-card p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-medium">外部桌宠（dsh-pet）</h3>
            <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
              {pet?.message ?? "正在读取桌宠状态…"}
            </p>
          </div>
          <Badge tone={pet?.running ? "running" : "neutral"}>{status}</Badge>
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={snapshot.petBusy || pet?.running === true}
            onClick={() => void store.startPet()}
          >
            启动桌宠
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={snapshot.petBusy || pet?.running !== true}
            onClick={() => void store.stopPet()}
          >
            关闭桌宠
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void store.refreshPet()}>
            刷新状态
          </Button>
        </div>

        <p className="mt-3 rounded-md bg-secondary px-3 py-2 text-[12.5px] leading-5 text-muted-foreground">
          程序路径写在数据目录的 <code className="font-mono">pet/companion.json</code>，
          或用环境变量 <code className="font-mono">KOTANA_PET_EXE</code> 指向
          dsh-pet.exe。Kotana 只通过它的本地接口说话，不读它的素材与记忆。
        </p>
      </section>

      <PetSettingsCard />

      <section className="rounded-lg border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-medium">更新</h3>
            <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
              {updateSummary(snapshot.petUpdate, snapshot.petUpdating)}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={snapshot.petBusy || snapshot.petUpdating}
              onClick={() => void store.checkPetUpdate()}
            >
              检查更新
            </Button>
            <Button
              size="sm"
              disabled={
                snapshot.petUpdating ||
                snapshot.petUpdate === null ||
                !snapshot.petUpdate.needsUpdate
              }
              onClick={() => void store.installPetUpdate()}
            >
              {snapshot.petUpdating ? "下载中…" : "安装更新"}
            </Button>
          </div>
        </div>
        <p className="mt-3 rounded-md bg-secondary px-3 py-2 text-[12.5px] leading-5 text-muted-foreground">
          更新从 GitHub Releases 下载（约 200 MB），装到数据目录{" "}
          <code className="font-mono">pet/versions/</code>，不动安装目录，
          所以不需要管理员权限。装完下次启动生效。
        </p>
      </section>

      <section className="rounded-lg border border-border bg-card p-4">
        <h3 className="text-sm font-medium">试说一句</h3>
        <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
          台词由 Kotana 给出、经本地接口送进桌宠，用来确认桥接是否通。
        </p>
        <div className="mt-3 flex gap-2">
          <Input
            value={line}
            onChange={(event) => setLine(event.target.value)}
            placeholder="想让桌宠说的话"
          />
          <Button
            size="sm"
            disabled={!line.trim()}
            onClick={() => void store.petSay(line)}
          >
            发送
          </Button>
        </div>
      </section>
    </div>
  );
}

/** 模型设置面板。 */
function SettingsPanel() {
  const store = useStore();
  const snapshot = useKotanaSnapshot(store);
  const provider = snapshot.provider;
  const persona = PERSONAS[resolvePersona(provider?.provider)];

  const [model, setModel] = useState(provider?.model ?? "");
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [autostart, setAutostartEnabled] = useState<boolean | null>(null);
  const [autostartError, setAutostartError] = useState<string | null>(null);

  useEffect(() => {
    setModel(provider?.model ?? "");
    setBaseUrl(provider?.baseUrl ?? "");
  }, [provider?.model, provider?.baseUrl]);

  useEffect(() => {
    void readAutostart()
      .then(setAutostartEnabled)
      .catch(() => {
        // 读不到就当未设置，不打扰用户。
        setAutostartEnabled(false);
      });
  }, []);

  const toggleAutostart = () => {
    setAutostartError(null);
    const next = !(autostart ?? false);
    void setAutostart(next)
      .then(setAutostartEnabled)
      .catch((error: unknown) => {
        setAutostartError(
          error instanceof Error ? error.message : String(error),
        );
      });
  };

  const save = () => {
    void store.updateProvider({
      provider: provider?.provider ?? "deepseek",
      ...(model.trim() ? { model: model.trim() } : {}),
      ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
    });
    setApiKey("");
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg border border-border bg-card p-3">
        <dl className="flex flex-col gap-2 text-[13px]">
          <div className="flex items-center justify-between">
            <dt className="text-muted-foreground">提供商</dt>
            <dd className="font-mono">{provider?.provider ?? "未配置"}</dd>
          </div>
          <div className="flex items-center justify-between">
            <dt className="text-muted-foreground">API Key</dt>
            <dd className="font-mono">
              {provider?.hasApiKey ? "已设置" : "未设置"}
            </dd>
          </div>
          <div className="flex items-center justify-between">
            <dt className="text-muted-foreground">运行模式</dt>
            <dd className="font-mono">
              {modeLabel(snapshot.runtimeMode)}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="shrink-0 text-muted-foreground">形象</dt>
            <dd className="truncate text-right" title={persona.hint}>
              {persona.label}
            </dd>
          </div>
          <div className="flex items-center justify-between">
            <dt className="text-muted-foreground">超时</dt>
            <dd className="font-mono">
              {provider ? `${provider.timeoutMs} ms` : "—"}
            </dd>
          </div>
          <div className="flex items-center justify-between">
            <dt className="text-muted-foreground">重试</dt>
            <dd className="font-mono">{provider ? provider.maxRetries : "—"}</dd>
          </div>
        </dl>
      </div>

      <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
        模型
        <Input value={model} onChange={(event) => setModel(event.target.value)} />
      </label>
      <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
        API 地址
        <Input
          value={baseUrl}
          onChange={(event) => setBaseUrl(event.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
        API Key
        <Input
          type="password"
          value={apiKey}
          placeholder={provider?.hasApiKey ? "已设置，留空则不修改" : "未设置"}
          onChange={(event) => setApiKey(event.target.value)}
        />
      </label>
      <Button size="sm" onClick={save}>
        保存设置
      </Button>
      <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card p-3">
        <div className="min-w-0">
          <p className="text-[13px]">开机自启</p>
          <p className="mt-0.5 text-[12px] leading-5 text-muted-foreground">
            登录 Windows 后静默启动到托盘，关窗只收起、不退出
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={toggleAutostart}
          disabled={autostart === null}
        >
          {autostart === null ? "读取中" : autostart ? "关闭" : "开启"}
        </Button>
      </div>
      {autostartError && (
        <p className="px-1 text-[12px] leading-5 text-destructive">
          {autostartError}
        </p>
      )}

      <p className="text-[12px] leading-5 text-muted-foreground">
        Key 只在本次进程内使用，不写入会话、记忆或日志文件。
      </p>
    </div>
  );
}

/** 面板里的空状态提示。 */
function Hint({ text }: { text: string }) {
  return <p className="px-1 py-4 text-[12px] leading-5 text-muted-foreground">{text}</p>;
}

/** 日志面板：只读展示最近的运行事件，用于排查问题。 */
function LogsPanel() {
  const store = useStore();
  const snapshot = useKotanaSnapshot(store);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <p className="text-[12px] leading-5 text-muted-foreground">
          运行日志写在数据目录的{" "}
          <span className="font-mono text-foreground">logs/run-events.jsonl</span>
          ，这里只读最近 200 条，最新在前。
        </p>
        <Button
          size="sm"
          variant="outline"
          disabled={snapshot.logsLoading}
          onClick={() => void store.refreshLogs()}
        >
          {snapshot.logsLoading ? "读取中" : "刷新"}
        </Button>
      </div>

      {snapshot.logs.length === 0 ? (
        <Hint text="还没有运行日志。发一条消息之后，这里会出现 run.started、provider.responded 这类事件。" />
      ) : (
        <ul className="flex flex-col gap-1.5">
          {snapshot.logs.map((event) => (
            <li
              key={event.eventId}
              className="rounded-md border border-border px-2.5 py-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-[12px]">
                  {event.eventType}
                </span>
                <span className="shrink-0 font-mono text-[12px] text-muted-foreground">
                  {formatClock(event.occurredAt)}
                </span>
              </div>
              <p className="mt-1 line-clamp-2 break-words text-[12px] leading-5 text-muted-foreground">
                {describeLog(event)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 把一条日志压成一行人话。 */
function describeLog(event: RunLogEvent): string {
  const payload = event.payload ?? {};
  const parts: string[] = [];

  for (const key of ["message", "toolName", "error", "reason", "provider", "model"]) {
    const value = payload[key];
    if (typeof value === "string" && value.trim()) {
      parts.push(`${key}：${value.trim()}`);
    }
  }

  if (parts.length === 0) {
    const keys = Object.keys(payload);
    if (keys.length > 0) {
      parts.push(JSON.stringify(payload));
    }
  }

  if (event.sessionId) {
    parts.push(`会话 ${event.sessionId.slice(-6)}`);
  }

  const text = parts.join(" · ") || event.level;
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

/** 任务状态对应的颜色。 */
function taskTone(status: TaskStatus) {
  if (status === "running") return "running" as const;
  if (status === "completed") return "success" as const;
  if (status === "failed" || status === "cancelled") return "danger" as const;
  return "neutral" as const;
}

/** 记忆类型标签（面板外也可能用）。 */
export function memoryBadge(memory: Memory) {
  return <Badge tone="accent">{memoryTypeLabel(memory.type)}</Badge>;
}
