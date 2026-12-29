import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  KotanaPetProcess,
  type PetBubblePayload,
  type PetEventListener,
  type PetEventName,
  type PetEventPayloads,
  type PetMenuItemSpec,
  type PetSettings,
  type PetSettingsPatch,
  type PetSkinCatalogItem,
  type PetWorkState,
} from "../adapters/pet/kotana-pet-process.js";
import { PetSettingsStore } from "../adapters/pet/pet-settings-store.js";
import type { RuntimeEnvironment, RuntimeMode } from "./config.js";

/** 桌宠运行时日志出口。 */
export type PetLog = (level: "info" | "warn" | "error", message: string) => void;

/** 桌宠启动失败错误（带稳定错误码）。 */
export class PetStartupError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PetStartupError";
    this.code = code;
  }
}

/** 创建桌宠运行时所需的选项。 */
export interface PetRuntimeOptions {
  readonly dataDir: string;
  readonly environment: RuntimeEnvironment;
  /** 当前模型服务商标识（如 `deepseek` / `google` / `anthropic`），供 `follow-provider` 自动切皮肤。 */
  readonly provider?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly log: PetLog;
  /** 桌宠异常退出时通知上层（推荐命名，与宿主是否退出解耦）。 */
  readonly onUnexpectedExit?: (error: Error) => void;
  /** 兼容旧调用方的异常退出回调；未提供 `onUnexpectedExit` 时使用。 */
  readonly onFatal?: (error: Error) => void;
}

/** 桌宠运行态与素材可用性快照。 */
export interface PetRuntimeStatus {
  readonly running: boolean;
  readonly hasSkins: boolean;
  readonly skinsDir?: string;
  readonly skinId?: string;
  /** 桌宠是否因启动失败或异常退出而处于降级状态。 */
  readonly degraded?: boolean;
  /** 最近一次启动失败或异常退出的诊断信息。 */
  readonly lastError?: string;
  readonly hint?: string;
}

/** 按运行模式、偏好与参数决定本次启动是否拉起桌宠。 */
export function shouldStartPetForMode(input: {
  readonly mode: RuntimeMode;
  readonly petAutostart: boolean;
  readonly noPet?: boolean;
}): { readonly start: boolean; readonly reason?: string } {
  if (input.mode === "headless") {
    return {
      start: false,
      reason: "运行模式为 headless，不启动桌宠。",
    };
  }
  if (input.noPet) {
    return {
      start: false,
      reason: "已通过 --no-pet 跳过桌宠启动。",
    };
  }
  if (!input.petAutostart) {
    return {
      start: false,
      reason: "设置里已关闭桌宠，本次不启动；可在值班台设置中心开启。",
    };
  }
  return { start: true };
}

/** 按严格退出兼容策略执行桌宠启动；默认降级记录诊断而不杀死核心。 */
export async function startPetWithPolicy(input: {
  readonly pet: Pick<PetRuntime, "start">;
  readonly strictExit: boolean;
  readonly log: PetLog;
}): Promise<{
  readonly started: boolean;
  readonly degraded: boolean;
  readonly error?: Error;
}> {
  try {
    await input.pet.start();
    return { started: true, degraded: false };
  } catch (caught) {
    const error = caught instanceof Error ? caught : new Error(String(caught));
    if (input.strictExit) {
      throw error;
    }
    input.log(
      "error",
      `桌宠启动失败，已降级为无桌宠模式继续运行：${error.message}`,
    );
    return { started: false, degraded: true, error };
  }
}

/** 按严格退出兼容策略处理桌宠运行中异常退出；默认降级不退出核心。 */
export function handlePetUnexpectedExit(input: {
  readonly error: Error;
  readonly strictExit: boolean;
  readonly log: PetLog;
  readonly onStrictExit: (error: Error) => void;
  readonly onDegraded?: () => void;
}): { readonly degraded: boolean; readonly exited: boolean } {
  input.log("error", `桌宠异常退出：${input.error.message}`);
  input.onDegraded?.();
  if (input.strictExit) {
    input.onStrictExit(input.error);
    return { degraded: true, exited: true };
  }
  input.log(
    "warn",
    "桌宠已进入降级状态，核心运行时继续运行；可通过控制接口或值班台重新拉起桌宠。",
  );
  return { degraded: true, exited: false };
}

/** 按模型服务商标识归一化匹配皮肤包 ID（兼容 `aboutme-pets` 与自定义 `skin.json`）。 */
export function resolveSkinIdForProvider(
  provider: string | undefined,
  skins: readonly PetSkinCatalogItem[],
): string | undefined {
  if (!provider || skins.length === 0) return undefined;
  const raw = provider.trim().toLowerCase();
  const canonical =
    raw.includes("deepseek") || raw.includes("dsh")
      ? "deepseek"
      : raw.includes("google") || raw.includes("gemini")
        ? "google"
        : raw.includes("anthropic") || raw.includes("claude")
          ? "anthropic"
          : raw.includes("openai") || raw.includes("gpt")
            ? "openai"
            : raw.includes("qwen")
              ? "qwen"
              : raw.includes("zhipu") || raw.includes("glm")
                ? "zhipu"
                : raw.includes("xai") || raw.includes("grok")
                  ? "xai"
                  : raw.includes("moonshot") || raw.includes("kimi")
                    ? "moonshot"
                    : raw;

  return (
    skins.find((s) => s.provider?.toLowerCase() === canonical)?.id ??
    skins.find((s) => s.id.toLowerCase() === raw)?.id ??
    skins.find((s) => s.id.toLowerCase().includes(canonical))?.id
  );
}

/**
 * 桌宠生命周期与命令/事件编排服务（基于自研 `surfaces/kotana-pet`）。
 *
 * - 遵循 `docs/TOOLS_API.md`：显式传入 `--runtime-dir`（仅单实例锁）与 `--skins-dir`；
 * - 业务偏好（皮肤、缩放、坐标、开关等）统一由宿主持久化到 `<dataDir>/pet.json`；
 * - 宿主下发命令（气泡、工作状态、动作、右键菜单树、设置），桌宠发射事件流供宿主按需监听。
 */
export class PetRuntime {
  private readonly options: PetRuntimeOptions;
  private readonly settingsStore: PetSettingsStore;
  private proc: KotanaPetProcess | undefined;
  private starting: Promise<void> | undefined;
  private cachedSettings: PetSettings | undefined;
  private cachedMenuItems: readonly PetMenuItemSpec[] = [];
  private degradedState = false;
  private lastErrorMessage: string | undefined;
  private readonly externalListeners = new Map<
    PetEventName,
    Set<(payload: unknown) => void>
  >();

  constructor(options: PetRuntimeOptions) {
    this.options = options;
    this.settingsStore = new PetSettingsStore(options.dataDir);
  }

  /** 桌宠进程是否运行中。 */
  get running(): boolean {
    return this.proc?.running ?? false;
  }

  /** 桌宠进程 PID（未运行时为 undefined）。 */
  get pid(): number | undefined {
    return this.proc?.pid;
  }

  /** 当前动态扫描生成的可用皮肤清单。 */
  get skins(): readonly PetSkinCatalogItem[] {
    return this.proc?.skins ?? [];
  }

  /** 当前生效皮肤 ID。 */
  get skinId(): string | undefined {
    return this.proc?.skinId ?? this.cachedSettings?.skinId;
  }

  /** 是否因启动失败或异常退出处于降级状态。 */
  get degraded(): boolean {
    return this.degradedState;
  }

  /** 最近一次启动失败或异常退出的诊断信息。 */
  get lastError(): string | undefined {
    return this.lastErrorMessage;
  }

  /** 订阅桌宠事件流（支持在 `start()` 前提前注册，重启桌宠后自动生效）。 */
  on<K extends PetEventName>(event: K, listener: PetEventListener<K>): () => void {
    let bucket = this.externalListeners.get(event);
    if (!bucket) {
      bucket = new Set();
      this.externalListeners.set(event, bucket);
    }
    const wrapped = (payload: unknown) => {
      void Promise.resolve(listener(payload as PetEventPayloads[K])).catch((err: unknown) => {
        this.options.log(
          "warn",
          `处理桌宠事件 ${event} 失败：${err instanceof Error ? err.message : String(err)}`,
        );
      });
    };
    bucket.add(wrapped);
    return () => {
      bucket?.delete(wrapped);
    };
  }

  /** 按自定义事件名订阅 `custom` 事件通道（如右键菜单触发的 `console.toggle`）。 */
  onCustom(
    name: string,
    listener: (payload: PetEventPayloads["custom"]) => void | Promise<void>,
  ): () => void {
    return this.on("custom", (event) => {
      if (event.name === name) {
        return listener(event);
      }
    });
  }

  /** 启动自研桌宠；已运行或启动中复用当前状态。无可用素材时默认跳过不拉起进程。 */
  async start(options?: { readonly allowSkipWhenNoSkins?: boolean }): Promise<void> {
    if (this.proc?.running) return;
    if (this.starting) return this.starting;

    const allowSkipWhenNoSkins = options?.allowSkipWhenNoSkins ?? true;
    this.starting = this.startInternal(allowSkipWhenNoSkins).finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  /** 停止桌宠（幂等）。 */
  async stop(): Promise<void> {
    if (this.starting) {
      await this.starting.catch(() => undefined);
    }
    const proc = this.proc;
    this.proc = undefined;
    this.degradedState = false;
    this.lastErrorMessage = undefined;
    if (proc) {
      await proc.stop();
    }
  }

  /** 下发文字气泡。 */
  showBubble(payload: PetBubblePayload): void {
    if (!this.proc?.running) {
      throw new Error("桌宠未运行，无法发送气泡");
    }
    this.proc.showBubble(payload);
  }

  /** 同步 Kotana 工作状态到桌宠。 */
  setState(state: PetWorkState, label?: string): void {
    if (!this.proc?.running) return;
    this.proc.setState(state, label);
  }

  /** 按动态动作列表播放指定动作。 */
  playAction(actionId: string, options?: { loop?: boolean; interruptible?: boolean }): void {
    if (!this.proc?.running) return;
    this.proc.playAction(actionId, options);
  }

  /** 覆盖注册桌宠右键菜单树；桌宠未启动时也会缓存，启动后自动下发。 */
  setMenuItems(items: readonly PetMenuItemSpec[]): void {
    this.cachedMenuItems = [...items];
    if (this.proc?.running) {
      this.proc.setMenuItems(this.cachedMenuItems);
    }
  }

  /** 读取宿主持久化的桌宠业务偏好。 */
  async getSettings(): Promise<PetSettings> {
    if (this.cachedSettings) return this.cachedSettings;
    const loaded = await this.settingsStore.load();
    this.cachedSettings = loaded;
    return loaded;
  }

  /** 读取运行态与本地素材可用性（供值班台展示清晰提示）。 */
  getStatus(): PetRuntimeStatus {
    const env = this.options.env ?? process.env;
    const resolvedDir = resolveCandidateSkinsDir(this.options.environment, env);
    const hasSkins = hasUsablePetSkins(resolvedDir);
    return {
      running: this.running,
      hasSkins,
      skinsDir: resolvedDir,
      degraded: this.degradedState,
      ...(this.lastErrorMessage === undefined
        ? {}
        : { lastError: this.lastErrorMessage }),
      ...(this.skinId === undefined ? {} : { skinId: this.skinId }),
      ...(hasSkins
        ? {}
        : {
            hint: "未检测到可用桌宠素材，请先运行 `pnpm pet:sync-skins` 拉取角色素材后再启动桌宠。",
          }),
    };
  }

  /** 当 `skinMode === "follow-provider"` 时，按当前模型服务商自动切换对应角色皮肤。 */
  syncProviderSkin(providerOverride?: string): void {
    if (!this.proc?.running) return;
    const settings = this.cachedSettings;
    if (!settings || settings.skinMode !== "follow-provider") return;
    const provider = providerOverride ?? this.options.provider;
    const targetSkinId = resolveSkinIdForProvider(provider, this.proc.skins);
    if (targetSkinId && targetSkinId !== this.proc.skinId) {
      this.proc.applySettings({ skinId: targetSkinId });
    }
  }

  /** 更新并持久化桌宠业务偏好；桌宠运行中同步热更新。 */
  async updateSettings(patch: PetSettingsPatch): Promise<PetSettings> {
    const next = await this.settingsStore.update(patch);
    this.cachedSettings = next;
    if (this.proc?.running) {
      const { schemaVersion: _v, ...rest } = next;
      this.proc.applySettings(rest);
      if (next.skinMode === "follow-provider") {
        this.syncProviderSkin();
      }
    }
    return next;
  }

  /** 触发桌宠重新扫描 `--skins-dir`。 */
  refreshSkins(): void {
    if (!this.proc?.running) return;
    this.proc.refreshSkins();
  }

  private async startInternal(allowSkipWhenNoSkins: boolean): Promise<void> {
    const env = this.options.env ?? process.env;
    if (env.KOTANA_PET_AUTOSTART?.trim() === "off") {
      this.options.log("warn", "KOTANA_PET_AUTOSTART=off，跳过桌宠启动。");
      return;
    }

    let paths: { readonly exePath: string; readonly skinsDir: string };
    try {
      paths = resolveKotanaPetPaths(this.options.environment, env);
    } catch (error) {
      if (
        allowSkipWhenNoSkins &&
        error instanceof PetStartupError &&
        error.code === "PET_SKINS_MISSING"
      ) {
        this.options.log("warn", `${error.message}，本次跳过启动桌宠。`);
        return;
      }
      this.degradedState = true;
      this.lastErrorMessage =
        error instanceof Error ? error.message : String(error);
      throw error;
    }

    const { exePath, skinsDir } = paths;
    const runtimeDir = resolve(this.options.dataDir, "pet");

    const proc = new KotanaPetProcess({
      exePath,
      runtimeDir,
      skinsDir,
      log: this.options.log,
      onUnexpectedExit: (error) => {
        if (this.proc === proc) {
          this.proc = undefined;
        }
        this.degradedState = true;
        this.lastErrorMessage = error.message;
        const notify =
          this.options.onUnexpectedExit ?? this.options.onFatal;
        notify?.(error);
      },
    });

    // 转发全部事件到外部订阅者，并把位置/皮肤变更持久化到宿主 `<dataDir>/pet.json`。
    const eventNames: readonly PetEventName[] = [
      "ready",
      "menu.click",
      "custom",
      "position.changed",
      "skin.changed",
      "settings.changed",
      "skins.updated",
      "interaction",
      "error",
    ];
    for (const name of eventNames) {
      proc.on(name, (payload) => {
        if (name === "position.changed") {
          const pos = payload as PetEventPayloads["position.changed"];
          void this.settingsStore
            .update({
              position: {
                x: pos.x,
                y: pos.y,
                monitor: pos.monitor ?? null,
              },
            })
            .then((saved) => {
              this.cachedSettings = saved;
            })
            .catch(() => undefined);
        } else if (name === "skin.changed") {
          const changed = payload as PetEventPayloads["skin.changed"];
          void this.settingsStore
            .update({ skinId: changed.skinId })
            .then((saved) => {
              this.cachedSettings = saved;
            })
            .catch(() => undefined);
        } else if (name === "settings.changed") {
          const changed = payload as PetEventPayloads["settings.changed"];
          if (
            changed.layerMode === "topmost" ||
            changed.layerMode === "normal" ||
            changed.layerMode === "bottom"
          ) {
            void this.settingsStore
              .update({ layerMode: changed.layerMode })
              .then((saved) => {
                this.cachedSettings = saved;
              })
              .catch(() => undefined);
          }
        } else if (name === "skins.updated") {
          if (this.cachedSettings?.skinMode === "follow-provider") {
            const nextSkinId = resolveSkinIdForProvider(
              this.options.provider,
              proc.skins,
            );
            if (nextSkinId && nextSkinId !== proc.skinId) {
              proc.applySettings({ skinId: nextSkinId });
            }
          }
        }

        const bucket = this.externalListeners.get(name);
        if (!bucket) return;
        for (const fn of bucket) {
          fn(payload);
        }
      });
    }

    try {
      await proc.start();
    } catch (error) {
      const startupError = new PetStartupError(
        "PET_LAUNCH_FAILED",
        `桌宠启动失败：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
      this.degradedState = true;
      this.lastErrorMessage = startupError.message;
      throw startupError;
    }

    this.proc = proc;
    this.degradedState = false;
    this.lastErrorMessage = undefined;

    // 启动就绪后下发宿主持久化的初始偏好与缓存菜单项。
    const settings = await this.getSettings().catch(() => undefined);
    if (settings) {
      const { schemaVersion: _v, ...patch } = settings;
      proc.applySettings(patch);
      if (settings.skinMode === "follow-provider") {
        this.syncProviderSkin();
      }
    }
    if (this.cachedMenuItems.length > 0) {
      proc.setMenuItems(this.cachedMenuItems);
    }
  }
}

/**
 * 校验皮肤目录中是否包含至少 1 个实际可播放的角色素材（避免仅有 `manifest.json` 无 `.webp` 时拉起报错）。
 * 兼容传入 `aboutme-pets` 根目录（自动下探 `pets/`）或直接传入皮肤集合目录。
 */
export function hasUsablePetSkins(skinsDir: string): boolean {
  if (!existsSync(skinsDir)) return false;

  const petsSub = join(skinsDir, "pets");
  const effectiveRoot =
    existsSync(petsSub) &&
    !existsSync(join(skinsDir, "skin.json")) &&
    !existsSync(join(skinsDir, "manifest.json"))
      ? petsSub
      : skinsDir;

  const mediaExts = [".webp", ".webm", ".png", ".jpg", ".jpeg", ".gif", ".svg"];
  const hasFileWithExt = (dir: string, exts: readonly string[]): boolean => {
    if (!existsSync(dir)) return false;
    try {
      return readdirSync(dir, { withFileTypes: true }).some(
        (entry) =>
          entry.isFile() &&
          exts.some((ext) => entry.name.toLowerCase().endsWith(ext)),
      );
    } catch {
      return false;
    }
  };

  try {
    for (const entry of readdirSync(effectiveRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const petDir = join(effectiveRoot, entry.name);
      if (existsSync(join(petDir, "skin.json"))) {
        if (
          hasFileWithExt(petDir, mediaExts) ||
          hasFileWithExt(join(petDir, "webm"), mediaExts) ||
          hasFileWithExt(join(petDir, "images"), mediaExts)
        ) {
          return true;
        }
      } else if (existsSync(join(petDir, "manifest.json"))) {
        if (hasFileWithExt(join(petDir, "spritesheet"), [".webp"])) {
          return true;
        }
      }
    }
  } catch {
    return false;
  }

  return false;
}

/** 解析当前环境对应的候选皮肤目录（不做存在性抛错）。 */
function resolveCandidateSkinsDir(
  environment: RuntimeEnvironment,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const appRoot = resolve(here, "..", "..");
  const repoRoot = resolve(appRoot, "..");
  const petSurfaceRoot = join(repoRoot, "surfaces", "kotana-pet");

  const explicitSkins = env.KOTANA_PET_SKINS_DIR?.trim();
  const explicitPetDir = env.KOTANA_PET_DIR?.trim();
  const explicitExe = env.KOTANA_PET_EXE?.trim();

  if (explicitSkins) return resolve(explicitSkins);
  if (explicitPetDir) return resolve(explicitPetDir, "skins");
  if (environment === "production") {
    const exePath = explicitExe
      ? resolve(explicitExe)
      : existsSync(resolve(appRoot, "..", "pet", "kotana-pet.exe"))
        ? resolve(appRoot, "..", "pet", "kotana-pet.exe")
        : resolve(appRoot, "resources", "pet", "kotana-pet.exe");
    return resolve(dirname(exePath), "skins");
  }
  const upstreamPets = join(petSurfaceRoot, "skins-upstream", "pets");
  const devSkins = join(petSurfaceRoot, "skins");
  return existsSync(upstreamPets)
    ? upstreamPets
    : existsSync(devSkins)
      ? devSkins
      : upstreamPets;
}

/** 解析自研桌宠可执行文件与皮肤包目录路径。 */
export function resolveKotanaPetPaths(
  environment: RuntimeEnvironment,
  env: NodeJS.ProcessEnv = process.env,
): { readonly exePath: string; readonly skinsDir: string } {
  const here = dirname(fileURLToPath(import.meta.url));
  const appRoot = resolve(here, "..", "..");
  const repoRoot = resolve(appRoot, "..");
  const petSurfaceRoot = join(repoRoot, "surfaces", "kotana-pet");

  const explicitExe = env.KOTANA_PET_EXE?.trim();
  const explicitPetDir = env.KOTANA_PET_DIR?.trim();
  const explicitSkins = env.KOTANA_PET_SKINS_DIR?.trim();

  let exePath: string | undefined;
  if (explicitExe) {
    exePath = resolve(explicitExe);
  } else if (explicitPetDir) {
    exePath = resolve(explicitPetDir, "kotana-pet.exe");
  } else if (environment === "production") {
    const portableCandidate = resolve(appRoot, "..", "pet", "kotana-pet.exe");
    const bundledCandidate = resolve(appRoot, "resources", "pet", "kotana-pet.exe");
    exePath = existsSync(portableCandidate) ? portableCandidate : bundledCandidate;
  } else {
    const releaseExe = join(petSurfaceRoot, "target", "release", "kotana-pet.exe");
    const debugExe = join(petSurfaceRoot, "target", "debug", "kotana-pet.exe");
    exePath = existsSync(releaseExe) ? releaseExe : debugExe;
  }

  if (!exePath || !existsSync(exePath)) {
    throw new PetStartupError(
      "PET_NOT_BUILT",
      `找不到自研桌宠程序：${exePath ?? "(未配置)"}。请先构建 surfaces/kotana-pet 或设置 KOTANA_PET_EXE。`,
    );
  }

  let skinsDir: string | undefined;
  if (explicitSkins) {
    skinsDir = resolve(explicitSkins);
  } else if (explicitPetDir) {
    skinsDir = resolve(explicitPetDir, "skins");
  } else if (environment === "production") {
    skinsDir = resolve(dirname(exePath), "skins");
  } else {
    const upstreamPets = join(petSurfaceRoot, "skins-upstream", "pets");
    const devSkins = join(petSurfaceRoot, "skins");
    skinsDir = existsSync(upstreamPets)
      ? upstreamPets
      : existsSync(devSkins)
        ? devSkins
        : upstreamPets;
  }

  if (!existsSync(skinsDir) || !hasUsablePetSkins(skinsDir)) {
    throw new PetStartupError(
      "PET_SKINS_MISSING",
      `未找到可用桌宠素材：${skinsDir}。请先运行 pnpm pet:sync-skins 拉取素材。`,
    );
  }

  return { exePath, skinsDir };
}
