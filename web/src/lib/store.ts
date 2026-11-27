import { useSyncExternalStore } from "react";
import type {
  ProviderConfigView,
  SkillView,
  ToolView,
} from "../../../src/application/runtime-facade.js";
import type { McpServerStatusView } from "../../../src/application/mcp-service.js";
import type { Memory } from "../../../src/domain/memory.js";
import {
  parseMcpServerConfigInput,
  type McpServerConfig,
} from "../../../src/domain/mcp.js";
import type { Mode } from "../../../src/domain/mode.js";
import type { RunLogEvent } from "../../../src/domain/run-log.js";
import { isCompanionSession, type Session } from "../../../src/domain/session.js";
import type { CreateSkillInput } from "../../../src/domain/skill.js";
import type { Task } from "../../../src/domain/task.js";
import type { PetCompanionStatus } from "../../../src/ports/pet-companion.js";
import type { PetUpdateInfo } from "../../../src/ports/pet-updater.js";
import type { PetSettings } from "../../../src/ports/pet-settings.js";
import type { KotanaClient } from "../../../src/sdk/client.js";
import { isKotanaCancellationError } from "../../../src/sdk/errors.js";
import { applyPersona, resolvePersona } from "./persona";
import type { ApprovalRequest, RuntimeBridge } from "./runtime.js";

/** 一次聊天回合的阶段。 */
export type ChatPhase = "idle" | "sending" | "streaming";

/** 主题。 */
export type Theme = "light" | "dark";

/** 设置面板的当前分区。 */
export type SettingsSection =
  | "tasks"
  | "memory"
  | "skills"
  | "mcp"
  | "logs"
  | "pet"
  | "settings";

/** 流式过程中某个工具调用的状态。 */
export interface StreamTool {
  readonly callId: string;
  readonly toolName: string;
  readonly status: "running" | "ok" | "error";
}

/** 界面需要的全部状态。 */
export interface KotanaSnapshot {
  readonly ready: boolean;
  /** 普通工作会话；伴侣聊天单独固定显示在「新对话」下方。 */
  readonly sessions: readonly Session[];
  readonly companionSession: Session | null;
  readonly activeSessionId: string | null;
  readonly session: Session | null;
  readonly runtimeMode: Mode;
  readonly tasks: readonly Task[];
  readonly memories: readonly Memory[];
  readonly skills: readonly SkillView[];
  readonly tools: readonly ToolView[];
  readonly mcpServers: readonly McpServerStatusView[];
  readonly mcpConfigText: string;
  readonly mcpBusy: boolean;
  readonly logs: readonly RunLogEvent[];
  readonly logsLoading: boolean;
  readonly pet: PetCompanionStatus | null;
  readonly petBusy: boolean;
  readonly petUpdate: PetUpdateInfo | null;
  readonly petUpdating: boolean;
  readonly petSettings: PetSettings | null;
  readonly petSettingsBusy: boolean;
  readonly provider: ProviderConfigView | null;
  readonly approvals: readonly ApprovalRequest[];
  readonly phase: ChatPhase;
  readonly streamText: string;
  readonly streamTools: readonly StreamTool[];
  readonly error: string | null;
  readonly theme: Theme;
  readonly settingsSection: SettingsSection;
  readonly settingsOpen: boolean;
  readonly sidebarOpen: boolean;
  readonly notice: string | null;
}

type StartChatResult = ReturnType<KotanaClient["startChat"]>;
type ChatInput = Parameters<KotanaClient["startChat"]>[0];
type ProviderInput = Parameters<KotanaClient["updateProviderConfig"]>[0];

const THEME_STORAGE_KEY = "kotana.theme";
const DEFAULT_MODE: Mode = "leisure";

/** 界面状态容器：所有状态变化只经过这里。 */
export class KotanaStore {
  private readonly bridge: RuntimeBridge;
  private readonly listeners = new Set<() => void>();
  private snapshot: KotanaSnapshot;
  private run: StartChatResult | null = null;
  private disposeApproval: (() => void) | null = null;
  private disposeRestart: (() => void) | null = null;
  private disposeFailure: (() => void) | null = null;
  private started = false;
  /** 尚未刷入快照的流式文本：按帧合并，避免每个 token 都重排一次 Markdown。 */
  private pendingText = "";
  private flushFrame: number | null = null;

  constructor(bridge: RuntimeBridge) {
    this.bridge = bridge;
    this.snapshot = {
      ready: false,
      sessions: [],
      companionSession: null,
      activeSessionId: null,
      session: null,
      runtimeMode: DEFAULT_MODE,
      tasks: [],
      memories: [],
      skills: [],
      tools: [],
      mcpServers: [],
      mcpConfigText: "",
      mcpBusy: false,
      logs: [],
      logsLoading: false,
      pet: null,
      petBusy: false,
      petUpdate: null,
      petUpdating: false,
      petSettings: null,
      petSettingsBusy: false,
      provider: null,
      approvals: [],
      phase: "idle",
      streamText: "",
      streamTools: [],
      error: null,
      theme: readStoredTheme(),
      settingsSection: "tasks",
      settingsOpen: false,
      sidebarOpen: false,
      notice: null,
    };
    applyTheme(this.snapshot.theme);
    applyMode(DEFAULT_MODE);
    applyPersona("kotana");
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): KotanaSnapshot => this.snapshot;

  private set(patch: Partial<KotanaSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** 只读连接，供组件直接调用 SDK 方法。 */
  get client(): KotanaClient {
    return this.bridge.client;
  }

  /** 首次进入界面时拉取全部基础数据。 */
  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;
    try {
      const metadata = await this.bridge.hydrate();
      this.set({
        provider: metadata.provider,
        skills: metadata.skills,
        tools: metadata.tools,
      });
      applyPersona(resolvePersona(metadata.provider?.provider));
      this.disposeApproval = await this.bridge.onApproval((request) => {
        this.set({ approvals: [...this.snapshot.approvals, request] });
      });
      this.disposeRestart = await this.bridge.onRuntimeRestarted(() => {
        void this.recoverAfterRestart();
      });
      this.disposeFailure = await this.bridge.onRuntimeFailed((message) => {
        this.set({ error: message });
      });
      await this.refresh();
      void this.refreshPet();
      void this.refreshMcp();
      const first = this.snapshot.sessions[0];
      if (first) await this.selectSession(first.id);
      this.set({ ready: true });
    } catch (error) {
      this.set({ ready: true, error: describeError(error) });
    }
  }

  /**
   * 后端崩溃后被 Rust 自动拉起，这里重新读一次元数据与会话，
   * 并把缓存里的审批清掉——旧进程里的待审批请求已经不存在了。
   */
  private async recoverAfterRestart(): Promise<void> {
    try {
      const metadata = await this.bridge.hydrate();
      this.set({
        provider: metadata.provider,
        skills: metadata.skills,
        tools: metadata.tools,
        approvals: [],
        notice: "Runtime 已自动重启，可以继续对话。",
      });
      applyPersona(resolvePersona(metadata.provider?.provider));
      await this.refresh();
      void this.refreshMcp();
    } catch (error) {
      this.set({ error: describeError(error) });
    }
  }

  /** 刷新会话、任务、记忆和模式。 */
  async refresh(): Promise<void> {
    const client = this.bridge.client;
    try {
      const [sessions, companionSession, tasks, memories, state] = await Promise.all([
        client.listSessions(),
        client.getOrCreateCompanionSession(),
        client.listTasks(),
        client.listMemories(),
        client.getState(),
      ]);
      const standardSessions = sessions.filter((session) => !isCompanionSession(session));
      this.set({
        sessions: sortSessions(standardSessions),
        companionSession,
        tasks,
        memories,
        runtimeMode: state.mode.mode,
      });
      applyMode(state.mode.mode);
    } catch (error) {
      this.set({ error: describeError(error) });
    }
  }

  /** 进入普通工作会话或长期保留的聊天会话。 */
  async selectSession(sessionId: string): Promise<void> {
    if (this.snapshot.activeSessionId === sessionId && this.snapshot.session) {
      this.set({ sidebarOpen: false });
      return;
    }
    try {
      const session = await this.bridge.client.getSession(sessionId);
      if (!session) {
        this.set({ error: "这个会话不存在或已被关闭。", sidebarOpen: false });
        return;
      }
      this.set({
        session,
        activeSessionId: session.id,
        sidebarOpen: false,
        error: null,
      });
    } catch (error) {
      this.set({ error: describeError(error) });
    }
  }

  /** 打开长期保留的一对一聊天；没有时由 Runtime 创建。 */
  async openCompanionChat(): Promise<void> {
    try {
      const session = await this.bridge.client.getOrCreateCompanionSession();
      this.set({ companionSession: session });
      await this.selectSession(session.id);
    } catch (error) {
      this.set({ error: describeError(error) });
    }
  }

  /** 新建会话并切过去。 */
  async createSession(): Promise<void> {
    try {
      const session = await this.bridge.client.createSession({});
      this.set({
        sessions: sortSessions([session, ...this.snapshot.sessions]),
        session,
        activeSessionId: session.id,
        sidebarOpen: false,
      });
    } catch (error) {
      this.set({ error: describeError(error) });
    }
  }

  /** 发送一条用户消息，并消费流式事件。 */
  async send(text: string): Promise<void> {
    const content = text.trim();
    if (!content || this.snapshot.phase !== "idle") return;

    const current = this.snapshot.session;
    const optimistic: Session | null = current
      ? {
          ...current,
          messages: [
            ...current.messages,
            {
              id: `local-${Date.now()}`,
              role: "user",
              content,
              createdAt: new Date().toISOString(),
            },
          ],
        }
      : null;

    this.set({
      phase: "sending",
      streamText: "",
      streamTools: [],
      error: null,
      notice: null,
      session: optimistic,
    });

    const input: ChatInput = {
      content,
      ...(this.snapshot.activeSessionId
        ? { sessionId: this.snapshot.activeSessionId }
        : {}),
    };

    try {
      const run = this.bridge.client.startChat(input);
      this.run = run;
      for await (const event of run.events) {
        switch (event.type) {
          case "text.delta":
            this.pendingText += event.text;
            this.scheduleStreamFlush();
            break;
          case "tool.started":
            this.set({
              phase: "streaming",
              streamTools: [
                ...this.snapshot.streamTools,
                {
                  callId: event.callId,
                  toolName: event.toolName,
                  status: "running",
                },
              ],
            });
            break;
          case "tool.completed":
            this.set({
              streamTools: this.snapshot.streamTools.map((tool) =>
                tool.callId === event.callId
                  ? { ...tool, status: event.ok ? "ok" : "error" }
                  : tool,
              ),
            });
            break;
          case "completed":
            this.flushStreamNow();
            this.set({
              session: event.result.session,
              activeSessionId: event.result.session.id,
              phase: "idle",
              streamText: "",
              streamTools: [],
            });
            break;
        }
      }
    } catch (error) {
      if (isKotanaCancellationError(error)) {
        this.set({ notice: "已取消本次回答。" });
      } else {
        this.set({ error: describeError(error) });
      }
    } finally {
      this.run?.dispose();
      this.run = null;
      this.flushStreamNow();
      this.set({ phase: "idle", streamText: "", streamTools: [] });
      void this.refresh();
    }
  }

  /** 把缓冲的流式文本合并进快照：每帧最多刷新一次。 */
  private scheduleStreamFlush(): void {
    if (this.flushFrame !== null) return;
    this.flushFrame = window.requestAnimationFrame(() => {
      this.flushFrame = null;
      if (this.pendingText.length === 0) return;
      const chunk = this.pendingText;
      this.pendingText = "";
      this.set({ phase: "streaming", streamText: this.snapshot.streamText + chunk });
    });
  }

  /** 结束一轮时丢弃尚未刷新的缓冲，避免竞态把旧文本写回。 */
  private flushStreamNow(): void {
    if (this.flushFrame !== null) {
      window.cancelAnimationFrame(this.flushFrame);
      this.flushFrame = null;
    }
    this.pendingText = "";
  }

  /** 取消正在进行的回答。 */
  cancel(): void {
    this.run?.cancel("用户取消");
  }

  /** 切换模式。 */
  async switchMode(mode: Mode): Promise<void> {
    try {
      const state = await this.bridge.client.switchMode(mode);
      this.set({ runtimeMode: state.mode.mode, tasks: state.tasks });
      applyMode(state.mode.mode);
    } catch (error) {
      this.set({ error: describeError(error) });
    }
  }

  /** 深浅色切换。 */
  toggleTheme(): void {
    const theme: Theme = this.snapshot.theme === "light" ? "dark" : "light";
    this.set({ theme });
    applyTheme(theme);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // 隐私模式下写不进去，忽略即可。
    }
  }

  /** 打开设置面板并切到指定分区。 */
  openSettings(section: SettingsSection = this.snapshot.settingsSection): void {
    this.set({ settingsSection: section, settingsOpen: true });
    if (section === "logs") {
      void this.refreshLogs();
    }
    if (section === "pet") {
      void this.loadPetSettings();
    }
    if (section === "mcp") {
      void this.loadMcpConfig();
    }
  }

  closeSettings(): void {
    this.set({ settingsOpen: false });
  }

  setSettingsSection(section: SettingsSection): void {
    this.set({ settingsSection: section });
    if (section === "logs") {
      void this.refreshLogs();
    }
    if (section === "mcp") {
      void this.loadMcpConfig();
    }
  }

  /** 读取最近的运行日志，最新在前。 */
  async refreshLogs(): Promise<void> {
    if (this.snapshot.logsLoading) {
      return;
    }
    this.set({ logsLoading: true });
    try {
      const logs = await this.bridge.client.queryLogs();
      this.set({
        logs: [...logs].slice(-200).reverse(),
        logsLoading: false,
      });
    } catch (error) {
      this.set({ error: describeError(error), logsLoading: false });
    }
  }

  /** 读取桌宠状态；设置面板打开时会调。 */
  async refreshPet(): Promise<void> {
    try {
      const pet = await this.bridge.client.getPetStatus();
      this.set({ pet });
    } catch (error) {
      this.set({ error: describeError(error) });
    }
  }

  /** 读取桌宠配置；打开「桌宠」分区时调。 */
  async loadPetSettings(): Promise<void> {
    if (this.snapshot.petSettingsBusy) return;
    this.set({ petSettingsBusy: true });
    try {
      const petSettings = await this.bridge.client.getPetSettings();
      this.set({ petSettings, petSettingsBusy: false });
    } catch (error) {
      this.set({ error: describeError(error), petSettingsBusy: false });
    }
  }

  /** 保存桌宠配置；保存后需要重启桌宠才会生效。 */
  async savePetSettings(next: PetSettings): Promise<void> {
    if (this.snapshot.petSettingsBusy) return;
    this.set({ petSettingsBusy: true, error: null });
    try {
      const petSettings = await this.bridge.client.updatePetSettings(next);
      this.set({
        petSettings,
        petSettingsBusy: false,
        notice: "桌宠配置已保存，重启桌宠后生效。",
      });
    } catch (error) {
      this.set({ error: describeError(error), petSettingsBusy: false });
    }
  }

  /** 启动桌宠；未配置程序路径时会把原因放到错误横幅里。 */
  async startPet(): Promise<void> {
    if (this.snapshot.petBusy) return;
    this.set({ petBusy: true, error: null });
    try {
      const pet = await this.bridge.client.startPet();
      this.set({ pet, petBusy: false, notice: pet.message });
    } catch (error) {
      this.set({ petBusy: false, error: describeError(error) });
    }
  }

  /** 关闭桌宠。 */
  async stopPet(): Promise<void> {
    if (this.snapshot.petBusy) return;
    this.set({ petBusy: true, error: null });
    try {
      await this.bridge.client.stopPet();
      const pet = await this.bridge.client.getPetStatus();
      this.set({ pet, petBusy: false, notice: "桌宠已关闭。" });
    } catch (error) {
      this.set({ petBusy: false, error: describeError(error) });
    }
  }

  /** 让桌宠念一句台词，用来确认桥接是否通。 */
  async petSay(text: string): Promise<void> {
    try {
      await this.bridge.client.sayPet(text);
      this.set({ notice: "台词已发送给桌宠。" });
    } catch (error) {
      this.set({ error: describeError(error) });
    }
  }

  /** 检查桌宠更新（会问 GitHub Releases，几十 KB 流量）。 */
  async checkPetUpdate(): Promise<void> {
    if (this.snapshot.petUpdating) return;
    this.set({ petBusy: true, error: null });
    try {
      const petUpdate = await this.bridge.client.checkPetUpdate();
      this.set({
        petUpdate,
        petBusy: false,
        notice: petUpdate.needsUpdate
          ? `有新版本 ${petUpdate.latest}（当前 ${petUpdate.current}）。`
          : `已是最新版本 ${petUpdate.current}。`,
      });
    } catch (error) {
      this.set({ petBusy: false, error: describeError(error) });
    }
  }

  /**
   * 安装桌宠更新。
   *
   * 下载约 200 MB，期间不要让用户以为卡死：界面用 petUpdating 显示进度文案。
   */
  async installPetUpdate(): Promise<void> {
    if (this.snapshot.petUpdating) return;
    const info = this.snapshot.petUpdate;
    if (info === null || !info.needsUpdate) return;

    this.set({ petUpdating: true, error: null });
    try {
      const result = await this.bridge.client.installPetUpdate(info);
      this.set({
        petUpdating: false,
        petUpdate: { ...info, current: result.version, needsUpdate: false },
        notice: `桌宠已更新到 ${result.version}，下次启动生效。`,
      });
    } catch (error) {
      this.set({ petUpdating: false, error: describeError(error) });
    }
  }

  toggleSidebar(): void {
    this.set({ sidebarOpen: !this.snapshot.sidebarOpen });
  }

  clearError(): void {
    this.set({ error: null });
  }

  clearNotice(): void {
    this.set({ notice: null });
  }

  /** 新建任务（直接执行，不再经过审批）。 */
  async createTask(title: string, description?: string): Promise<void> {
    try {
      const task = await this.bridge.client.createTask({
        title,
        ...(description ? { description } : {}),
      });
      this.set({ tasks: [...this.snapshot.tasks, task], settingsSection: "tasks" });
    } catch (error) {
      this.set({ error: describeError(error) });
    }
  }

  /** 推进任务状态。 */
  async taskAction(
    taskId: string,
    action: "start" | "pause" | "resume",
    checkpoint?: string,
  ): Promise<void> {
    try {
      const task =
        action === "start"
          ? await this.bridge.client.startTask(taskId)
          : action === "pause"
            ? await this.bridge.client.pauseTask(taskId, checkpoint)
            : await this.bridge.client.resumeTask(taskId);
      this.set({
        tasks: this.snapshot.tasks.map((item) =>
          item.id === task.id ? task : item,
        ),
      });
      void this.refresh();
    } catch (error) {
      this.set({ error: describeError(error) });
    }
  }

  /** 写入一条记忆。 */
  async createMemory(
    content: string,
    type: Memory["type"] = "note",
    tags: readonly string[] = [],
  ): Promise<void> {
    try {
      const memory = await this.bridge.client.createMemory({
        content,
        type,
        ...(tags.length > 0 ? { tags: [...tags] } : {}),
      });
      this.set({
        memories: [memory, ...this.snapshot.memories],
        settingsSection: "memory",
      });
    } catch (error) {
      this.set({ error: describeError(error) });
    }
  }

  /** 归档一条记忆。 */
  async archiveMemory(memoryId: string): Promise<void> {
    try {
      const memory = await this.bridge.client.archiveMemory(memoryId);
      this.set({
        memories: this.snapshot.memories.map((item) =>
          item.id === memory.id ? memory : item,
        ),
      });
    } catch (error) {
      this.set({ error: describeError(error) });
    }
  }

  /** 检索记忆；空查询就回到全量列表。 */
  async searchMemories(query: string): Promise<void> {
    const keyword = query.trim();
    try {
      if (!keyword) {
        const memories = await this.bridge.client.listMemories();
        this.set({ memories });
        return;
      }
      const memories = await this.bridge.client.searchMemories(keyword);
      this.set({ memories });
    } catch (error) {
      this.set({ error: describeError(error) });
    }
  }

  /** 更新 Provider 配置（API Key 只停留在进程内）。 */
  async updateProvider(input: ProviderInput): Promise<void> {
    try {
      const provider = await this.bridge.client.updateProviderConfig(input);
      this.set({ provider, notice: "模型设置已更新。" });
      applyPersona(resolvePersona(provider.provider));
      // Runtime 重建会重连 MCP，稍后再刷新状态。
      void this.refreshMcp();
    } catch (error) {
      this.set({ error: describeError(error) });
    }
  }

  /** 新增本地技能；写入成功后就地更新列表，不重载整页状态。 */
  async createSkill(input: CreateSkillInput): Promise<void> {
    try {
      const skill = await this.bridge.client.createSkill(input);
      this.set({
        skills: [
          ...this.snapshot.skills.filter((item) => item.name !== skill.name),
          skill,
        ],
        notice: `技能「${skill.name}」已添加。`,
        error: null,
      });
    } catch (error) {
      this.set({ error: describeError(error) });
    }
  }

  /** 删除本地技能。 */
  async removeSkill(name: string): Promise<void> {
    try {
      const removed = await this.bridge.client.removeSkill(name);
      if (!removed) {
        this.set({ notice: `技能「${name}」不存在或已被删除。` });
        return;
      }

      this.set({
        skills: this.snapshot.skills.filter((item) => item.name !== name),
        notice: `技能「${name}」已删除。`,
        error: null,
      });
    } catch (error) {
      this.set({ error: describeError(error) });
    }
  }

  /** 读取 MCP 服务器状态；启动后与操作完成后都会刷新。 */
  async refreshMcp(): Promise<void> {
    try {
      const mcpServers = await this.bridge.client.listMcpServers();
      this.set({ mcpServers });
    } catch (error) {
      this.set({ error: describeError(error) });
    }
  }

  /** 读取 MCP 原始配置，并格式化到编辑框。 */
  async loadMcpConfig(): Promise<void> {
    if (this.snapshot.mcpBusy) return;
    this.set({ mcpBusy: true, error: null });
    try {
      const [mcpServers, config] = await Promise.all([
        this.bridge.client.listMcpServers(),
        this.bridge.client.getMcpConfig(),
      ]);
      this.set({
        mcpServers,
        mcpConfigText: formatMcpConfigText(config),
        mcpBusy: false,
      });
    } catch (error) {
      this.set({ mcpBusy: false, error: describeError(error) });
    }
  }

  /** 保存编辑框里的 JSON 配置；成功返回 true。 */
  async saveMcpConfigText(text: string): Promise<boolean> {
    let parsed: unknown = [];

    // 空编辑框表示清空配置，不要求用户先写一个 `[]`。
    if (text.trim()) {
      try {
        parsed = JSON.parse(text);
      } catch {
        this.set({ error: "MCP 配置不是有效 JSON。" });
        return false;
      }
    }

    let servers: readonly McpServerConfig[];

    try {
      servers = parseMcpServerConfigInput(parsed);
    } catch (error) {
      this.set({ error: describeError(error) });
      return false;
    }

    if (this.snapshot.mcpBusy) return false;
    this.set({ mcpBusy: true, error: null });

    try {
      const mcpServers = await this.bridge.client.saveMcpConfig(servers);
      const config = await this.bridge.client.getMcpConfig();
      const enabled = mcpServers.filter((server) => server.enabled);
      const failed = enabled.filter((server) => server.state === "failed");

      this.set({
        mcpServers,
        mcpConfigText: formatMcpConfigText(config),
        mcpBusy: false,
        // 保存成功不等于连接成功，提示必须以服务器最终状态为准。
        notice:
          failed.length > 0
            ? `MCP 配置已保存，但 ${failed.length} 个服务器连接失败。`
            : enabled.length > 0
              ? `MCP 配置已保存，${enabled.length} 个服务器已连接。`
              : "MCP 配置已保存。",
        error:
          failed.length > 0
            ? failed
                .map((server) => `${server.id}：${server.message ?? "连接失败"}`)
                .join("；")
            : null,
      });
      return failed.length === 0;
    } catch (error) {
      this.set({ mcpBusy: false, error: describeError(error) });
      return false;
    }
  }

  /** 重启一个 MCP 服务器。 */
  async restartMcpServer(serverId: string): Promise<void> {
    if (this.snapshot.mcpBusy) return;
    this.set({ mcpBusy: true, error: null });
    try {
      const mcpServers = await this.bridge.client.restartMcpServer(serverId);
      const server = mcpServers.find((item) => item.id === serverId);
      const failed = server?.state === "failed";

      this.set({
        mcpServers,
        mcpBusy: false,
        notice: failed
          ? `MCP 服务器「${serverId}」重启失败。`
          : `MCP 服务器「${serverId}」已重启。`,
        error: failed ? (server?.message ?? "连接失败") : null,
      });
    } catch (error) {
      this.set({ mcpBusy: false, error: describeError(error) });
    }
  }

  /** 启用或停用一个 MCP 服务器。 */
  async setMcpServerEnabled(serverId: string, enabled: boolean): Promise<void> {
    if (this.snapshot.mcpBusy) return;
    this.set({ mcpBusy: true, error: null });
    try {
      const mcpServers = await this.bridge.client.setMcpServerEnabled(
        serverId,
        enabled,
      );
      const server = mcpServers.find((item) => item.id === serverId);
      const failed = enabled && server?.state === "failed";

      this.set({
        mcpServers,
        mcpBusy: false,
        notice: failed
          ? `MCP 服务器「${serverId}」启用失败。`
          : enabled
            ? `MCP 服务器「${serverId}」已启用。`
            : `MCP 服务器「${serverId}」已停用。`,
        error: failed ? (server?.message ?? "连接失败") : null,
      });
    } catch (error) {
      this.set({ mcpBusy: false, error: describeError(error) });
    }
  }

  /** 处理审批请求。 */
  async decideApproval(commandId: string, approved: boolean): Promise<void> {
    try {
      await this.bridge.decide(
        commandId,
        approved ? "approved" : "rejected",
        approved ? undefined : "用户拒绝",
      );
      this.set({
        approvals: this.snapshot.approvals.filter(
          (request) => request.command.id !== commandId,
        ),
        notice: approved ? "已批准并执行。" : "已拒绝该操作。",
      });
      void this.refresh();
    } catch (error) {
      this.set({ error: describeError(error) });
    }
  }

  /** 释放订阅。 */
  dispose(): void {
    this.run?.dispose();
    this.run = null;
    this.disposeApproval?.();
    this.disposeApproval = null;
    this.disposeRestart?.();
    this.disposeRestart = null;
    this.disposeFailure?.();
    this.disposeFailure = null;
  }
}

/** 订阅 store 的 React hook。 */
export function useKotanaSnapshot(store: KotanaStore): KotanaSnapshot {
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
}

/** 按最近更新倒序排列会话。 */
function sortSessions(sessions: readonly Session[]): Session[] {
  return [...sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** 读取上次选择的主题，默认浅色纸面。 */
function readStoredTheme(): Theme {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // 读不到就用默认值。
  }
  return "light";
}

/** 把主题写到根元素。 */
function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle("dark", theme === "dark");
}

/** 把模式写到根元素，供 CSS 调色。 */
function applyMode(mode: Mode): void {
  document.documentElement.dataset.mode = mode;
}

/** 把 MCP 配置填进编辑框；空配置保持空白，让占位示例可见。 */
function formatMcpConfigText(servers: readonly McpServerConfig[]): string {
  return servers.length > 0 ? JSON.stringify(servers, null, 2) : "";
}

/** 把异常转成可以展示的一句话。 */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "发生了未知错误。";
}
