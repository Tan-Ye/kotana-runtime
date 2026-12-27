import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { createInterface } from "node:readline";

/** 桌宠日志级别。 */
export type PetProcessLogLevel = "info" | "warn" | "error";

/** 桌宠日志输出函数。 */
export type PetProcessLog = (level: PetProcessLogLevel, message: string) => void;

/** 动态扫描生成的动作条目。 */
export interface PetActionItem {
  readonly id: string;
  readonly label: string;
  readonly category: string;
  readonly slot?: string;
  readonly file: string;
  readonly type: "webm" | "image" | "spritesheet";
  readonly loopPlay: boolean;
  readonly noMirror: boolean;
  readonly weight: number;
  readonly sheet?: {
    readonly frameWidth: number;
    readonly frameHeight: number;
    readonly columns: number;
    readonly rows: number;
    readonly frameCount: number;
    readonly fps: number;
  };
}

/** 动态扫描生成的表情包条目。 */
export interface PetMemeItem {
  readonly id: string;
  readonly label: string;
  readonly file: string;
}

/** 动态扫描生成的单个形象完整目录项。 */
export interface PetSkinCatalogItem {
  readonly id: string;
  readonly name: string;
  readonly provider?: string;
  readonly author?: string;
  readonly license?: string;
  readonly preview?: string;
  readonly baseSize: { readonly width: number; readonly height: number };
  readonly hitBox?: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly bubbleTheme: {
    readonly accent: string;
    readonly background: string;
    readonly text: string;
  };
  readonly slots: Readonly<Record<string, readonly string[]>>;
  readonly categories: Readonly<Record<string, readonly string[]>>;
  readonly actions: readonly PetActionItem[];
  readonly memes: readonly PetMemeItem[];
}

/** 窗口坐标信息。 */
export interface PetPosition {
  readonly x: number | null;
  readonly y: number | null;
  readonly monitor: string | null;
}

/** 桌宠窗口图层优先级。 */
export type PetLayerMode = "topmost" | "normal" | "bottom";

/** 桌宠业务偏好（由宿主持久化在 `<dataDir>/pet.json`）。 */
export interface PetSettings {
  readonly schemaVersion: 1;
  readonly skinId: string;
  readonly skinMode: "manual" | "follow-provider";
  readonly layerMode: PetLayerMode;
  readonly scale: number;
  readonly position: PetPosition;
  readonly locked: boolean;
  readonly confineToScreen: boolean;
  readonly casualEnabled: boolean;
  readonly walkEnabled: boolean;
  readonly sleepAfterMinutes: number;
  readonly muted: boolean;
  readonly volume: number;
}

/** `settings.apply` 允许的增量更新字段。 */
export type PetSettingsPatch = Partial<Omit<PetSettings, "schemaVersion">>;

/** Kotana 工作状态。 */
export type PetWorkState = "idle" | "busy" | "waiting" | "error" | "sleep";

/** 宿主通过 `menu.set` 注册的右键菜单节点（支持子菜单与自定义事件）。 */
export interface PetMenuItemSpec {
  readonly id: string;
  readonly label: string;
  readonly enabled?: boolean;
  readonly separator?: boolean;
  readonly children?: readonly PetMenuItemSpec[];
  readonly event?: string;
  readonly payload?: unknown;
  readonly localAction?: {
    readonly cmd: string;
    readonly payload?: Record<string, unknown>;
  };
}

/** `bubble.show` 命令载荷。 */
export interface PetBubblePayload {
  readonly text: string;
  readonly meme?: string;
  readonly durationMs?: number;
  readonly priority?: string;
}

/** 桌宠发射的事件类型映射。 */
export interface PetEventPayloads {
  readonly ready: {
    readonly schemaVersion: number;
    readonly pid: number;
    readonly runtimeDir: string;
    readonly skinsDir: string;
    readonly skinId: string;
    readonly skins: readonly PetSkinCatalogItem[];
  };
  readonly "menu.click": {
    readonly itemId: string;
    readonly label: string;
    readonly payload?: unknown;
  };
  readonly custom: {
    readonly name: string;
    readonly source: string;
    readonly itemId?: string;
    readonly payload?: unknown;
  };
  readonly "position.changed": {
    readonly x: number;
    readonly y: number;
    readonly monitor?: string;
  };
  readonly "skin.changed": {
    readonly skinId: string;
    readonly provider?: string;
    readonly actions: readonly PetActionItem[];
  };
  readonly "settings.changed": {
    readonly layerMode?: PetLayerMode;
  };
  readonly "skins.updated": {
    readonly skins: readonly PetSkinCatalogItem[];
  };
  readonly interaction: {
    readonly kind: string;
  };
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly fatal: boolean;
  };
}

export type PetEventName = keyof PetEventPayloads;
export type PetEventListener<K extends PetEventName> = (
  payload: PetEventPayloads[K],
) => void | Promise<void>;

/** 创建 `KotanaPetProcess` 所需的显式配置。 */
export interface KotanaPetProcessOptions {
  /** `kotana-pet.exe` 可执行文件绝对路径。 */
  readonly exePath: string;
  /** 运行时单实例锁目录（绝对路径，不存业务配置）。 */
  readonly runtimeDir: string;
  /** 皮肤包根目录（绝对路径）。 */
  readonly skinsDir: string;
  /** 日志输出函数。 */
  readonly log?: PetProcessLog;
  /** 进程非预期退出回调。 */
  readonly onUnexpectedExit?: (error: Error) => void;
  /** 启动等待 `ready` 事件的超时时间（毫秒）；默认 15 秒。 */
  readonly readyTimeoutMs?: number;
  /** 测试可注入假 spawn。 */
  readonly spawn?: typeof spawn;
}

/**
 * Kotana 自研桌宠子进程适配器。
 *
 * 遵循 `docs/TOOLS_API.md` 进程型契约：
 * - 启动时显式传入 `--runtime-dir`、`--skins-dir`、`--stdio`；
 * - 宿主通过 stdin JSONL 下发命令；
 * - 桌宠通过 stdout JSONL 持续发射事件流，宿主按需订阅（含 `onCustom` 自定义事件监听）。
 */
export class KotanaPetProcess {
  private readonly exePath: string;
  private readonly runtimeDir: string;
  private readonly skinsDir: string;
  private readonly log: PetProcessLog;
  private readonly onUnexpectedExit: ((error: Error) => void) | undefined;
  private readonly readyTimeoutMs: number;
  private readonly spawnImpl: typeof spawn;

  private child: ChildProcess | null = null;
  private stopping = false;
  private skinsSnapshot: readonly PetSkinCatalogItem[] = [];
  private activeSkinId: string | undefined;
  private readonly listeners = new Map<PetEventName, Set<(payload: unknown) => void>>();

  constructor(options: KotanaPetProcessOptions) {
    if (!isAbsolute(options.exePath)) {
      throw new Error(`桌宠 exePath 必须是绝对路径：${options.exePath}`);
    }
    if (!isAbsolute(options.runtimeDir)) {
      throw new Error(`桌宠 runtimeDir 必须是绝对路径：${options.runtimeDir}`);
    }
    if (!isAbsolute(options.skinsDir)) {
      throw new Error(`桌宠 skinsDir 必须是绝对路径：${options.skinsDir}`);
    }

    this.exePath = resolve(options.exePath);
    this.runtimeDir = resolve(options.runtimeDir);
    this.skinsDir = resolve(options.skinsDir);
    this.log = options.log ?? (() => undefined);
    this.onUnexpectedExit = options.onUnexpectedExit;
    this.readyTimeoutMs = options.readyTimeoutMs ?? 15_000;
    this.spawnImpl = options.spawn ?? spawn;
  }

  /** 进程是否正在运行。 */
  get running(): boolean {
    return this.child !== null && this.child.exitCode === null && !this.child.killed;
  }

  /** 子进程 PID（未运行时为 undefined）。 */
  get pid(): number | undefined {
    return this.child?.pid;
  }

  /** 最近一次 `ready` / `skins.updated` 上报的动态皮肤列表。 */
  get skins(): readonly PetSkinCatalogItem[] {
    return this.skinsSnapshot;
  }

  /** 当前生效的皮肤 ID。 */
  get skinId(): string | undefined {
    return this.activeSkinId;
  }

  /** 订阅桌宠事件流；返回取消订阅函数。 */
  on<K extends PetEventName>(event: K, listener: PetEventListener<K>): () => void {
    let bucket = this.listeners.get(event);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(event, bucket);
    }
    const wrapped = (payload: unknown) => {
      void Promise.resolve(listener(payload as PetEventPayloads[K])).catch((err: unknown) => {
        this.log(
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

  /** 按自定义事件名订阅 `custom` 事件通道（如右键菜单绑定的 `console.toggle`）。 */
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

  /** 启动桌宠子进程并等待 `ready` 事件。 */
  async start(): Promise<PetEventPayloads["ready"]> {
    if (this.running) {
      throw new Error("桌宠进程已在运行中");
    }
    if (!existsSync(this.exePath)) {
      throw new Error(`找不到桌宠可执行文件：${this.exePath}`);
    }
    if (!existsSync(this.skinsDir)) {
      throw new Error(`找不到桌宠皮肤目录：${this.skinsDir}`);
    }

    this.stopping = false;
    const child = this.spawnImpl(
      this.exePath,
      [
        "--runtime-dir",
        this.runtimeDir,
        "--skins-dir",
        this.skinsDir,
        "--stdio",
      ],
      {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    this.child = child;

    const stderrLines: string[] = [];
    if (child.stderr) {
      const errRl = createInterface({ input: child.stderr });
      errRl.on("line", (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        stderrLines.push(trimmed);
        if (stderrLines.length > 20) stderrLines.shift();
        this.log("warn", trimmed);
      });
    }

    return await new Promise<PetEventPayloads["ready"]>((resolveReady, rejectReady) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        void this.stop();
        rejectReady(new Error(`等待桌宠就绪超时（${this.readyTimeoutMs}ms）`));
      }, this.readyTimeoutMs);

      const finishError = (error: Error) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          rejectReady(error);
        } else if (!this.stopping) {
          this.onUnexpectedExit?.(error);
        }
      };

      child.on("error", (err) => {
        this.child = null;
        finishError(new Error(`拉起桌宠进程失败：${err.message}`));
      });

      child.on("exit", (code, signal) => {
        if (this.child === child) {
          this.child = null;
        }
        const detail = stderrLines.length > 0 ? `（${stderrLines.at(-1)}）` : "";
        const reason =
          signal !== null
            ? `桌宠进程被信号 ${signal} 终止${detail}`
            : `桌宠进程已退出（退出码 ${String(code ?? -1)}）${detail}`;
        finishError(new Error(reason));
      });

      if (child.stdout) {
        const outRl = createInterface({ input: child.stdout });
        outRl.on("line", (line) => {
          const trimmed = line.trim();
          if (!trimmed) return;
          let parsed: { event?: unknown; payload?: unknown };
          try {
            parsed = JSON.parse(trimmed) as { event?: unknown; payload?: unknown };
          } catch {
            this.log("warn", `忽略非 JSON 桌宠输出：${trimmed}`);
            return;
          }
          if (typeof parsed.event !== "string") return;

          const eventName = parsed.event as PetEventName;
          const payload = parsed.payload;

          if (eventName === "ready" && payload && typeof payload === "object") {
            const readyPayload = payload as PetEventPayloads["ready"];
            this.skinsSnapshot = readyPayload.skins ?? [];
            this.activeSkinId = readyPayload.skinId;
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolveReady(readyPayload);
            }
          } else if (eventName === "skins.updated" && payload && typeof payload === "object") {
            const updated = payload as PetEventPayloads["skins.updated"];
            this.skinsSnapshot = updated.skins ?? [];
          } else if (eventName === "skin.changed" && payload && typeof payload === "object") {
            const changed = payload as PetEventPayloads["skin.changed"];
            this.activeSkinId = changed.skinId;
          }

          this.dispatchEvent(eventName, payload);
        });
      }
    });
  }

  /** 向桌宠下发文字气泡命令。 */
  showBubble(payload: PetBubblePayload): void {
    this.sendCommand("bubble.show", payload);
  }

  /** 同步 Kotana 工作状态。 */
  setState(state: PetWorkState, label?: string): void {
    this.sendCommand("state.set", label === undefined ? { state } : { state, label });
  }

  /** 播放指定动作（来自当前皮肤的动态动作列表）。 */
  playAction(actionId: string, options?: { loop?: boolean; interruptible?: boolean }): void {
    this.sendCommand("action.play", {
      actionId,
      ...(options?.loop === undefined ? {} : { loop: options.loop }),
      ...(options?.interruptible === undefined
        ? {}
        : { interruptible: options.interruptible }),
    });
  }

  /** 覆盖注册桌宠右键菜单树。 */
  setMenuItems(items: readonly PetMenuItemSpec[]): void {
    this.sendCommand("menu.set", { items });
  }

  /** 下发/热更新桌宠运行态偏好。 */
  applySettings(patch: PetSettingsPatch): void {
    this.sendCommand("settings.apply", patch);
  }

  /** 触发桌宠重新扫描 `--skins-dir`。 */
  refreshSkins(): void {
    this.sendCommand("skins.refresh", {});
  }

  /** 优雅停止桌宠进程（幂等）。 */
  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;

    this.stopping = true;
    try {
      if (child.stdin && !child.stdin.destroyed) {
        child.stdin.write(`${JSON.stringify({ cmd: "shutdown", payload: {} })}\n`);
        child.stdin.end();
      }
    } catch {
      // 管道可能已关闭
    }

    await new Promise<void>((resolveStop) => {
      if (child.exitCode !== null) {
        resolveStop();
        return;
      }
      const killTimer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // 忽略已退出
        }
        resolveStop();
      }, 3000);

      child.once("exit", () => {
        clearTimeout(killTimer);
        resolveStop();
      });
    });

    if (this.child === child) {
      this.child = null;
    }
  }

  private sendCommand(cmd: string, payload: unknown): void {
    const child = this.child;
    if (!child || !child.stdin || child.stdin.destroyed || child.exitCode !== null) {
      throw new Error("桌宠未运行，无法发送指令");
    }
    child.stdin.write(`${JSON.stringify({ cmd, payload })}\n`);
  }

  private dispatchEvent(eventName: PetEventName, payload: unknown): void {
    const bucket = this.listeners.get(eventName);
    if (!bucket) return;
    for (const listener of bucket) {
      listener(payload);
    }
  }
}
