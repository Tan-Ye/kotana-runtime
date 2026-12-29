import { useSyncExternalStore } from "react";

/** 值班台内置的三套视觉主题。 */
export type ConsoleTheme = "porcelain" | "abyss" | "sage";

/** 值班台双层视角：日常交流层 / 开发者观测层。 */
export type ConsoleLayer = "daily" | "developer";

/** 主题选项元数据，供顶栏主题切换器渲染。 */
export const CONSOLE_THEMES: readonly {
  readonly value: ConsoleTheme;
  readonly label: string;
  readonly title: string;
}[] = [
  { value: "porcelain", label: "宣纸", title: "宣纸浅色主题" },
  { value: "abyss", label: "夜班", title: "深海夜班暗色主题" },
  { value: "sage", label: "墨青", title: "云母墨青主题" },
];

/** 默认 Q 版管家头像的固定标识。 */
export const DEFAULT_AVATAR_ID = "default-chibi";

/** 默认头像资源路径（常规尺寸与高清尺寸）。 */
export const DEFAULT_AVATAR_SRC = "/personas/kotana-chibi-192.jpg";
export const DEFAULT_AVATAR_HD_SRC = "/personas/kotana-chibi-512.jpg";

/** 本地存储键名；落盘于 WebView2 的 `<dataDir>/web-console/webview`。 */
export const UI_PREFERENCES_STORAGE_KEY = "kotana.web-console.ui-preferences.v1";

/** 历史头像最多保留条数，防止无限占用本地存储配额。 */
export const MAX_SAVED_AVATARS = 16;

/** 单张压缩后头像 Data URL 的最大字符长度上限（约 250KB 二进制）。 */
export const MAX_AVATAR_DATA_URL_LENGTH = 360_000;

/** 用户上传并保存的一条头像记录。 */
export interface SavedAvatarRecord {
  readonly id: string;
  readonly name: string;
  readonly dataUrl: string;
  readonly createdAt: string;
}

/** 持久化在本地存储中的 JSON 结构（带 schemaVersion）。 */
interface PersistedUiPreferencesV1 {
  readonly schemaVersion: 1;
  readonly theme: ConsoleTheme;
  readonly activeAvatarId: string;
  readonly savedAvatars: readonly SavedAvatarRecord[];
  readonly inspectorOpen: boolean;
  readonly layer?: ConsoleLayer;
}

/** 前端订阅的界面偏好快照。 */
export interface UiPreferencesSnapshot {
  readonly schemaVersion: 1;
  readonly theme: ConsoleTheme;
  readonly activeAvatarId: string;
  readonly savedAvatars: readonly SavedAvatarRecord[];
  readonly inspectorOpen: boolean;
  readonly layer: ConsoleLayer;
  /** 本地偏好 JSON 损坏或写入失败时的可读错误，绝不静默吞掉。 */
  readonly storageError: string | null;
}

/** 最小键值存储接口，便于在 Node 单测中注入内存实现。 */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function isConsoleTheme(value: unknown): value is ConsoleTheme {
  return value === "porcelain" || value === "abyss" || value === "sage";
}

function isConsoleLayer(value: unknown): value is ConsoleLayer {
  return value === "daily" || value === "developer";
}

/** 仅允许安全位图 Data URL，禁止 image/svg+xml 等可执行负载。 */
const SAFE_AVATAR_DATA_URL =
  /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/iu;

function isSavedAvatarRecord(value: unknown): value is SavedAvatarRecord {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate["id"] === "string" &&
    candidate["id"].trim() !== "" &&
    typeof candidate["name"] === "string" &&
    typeof candidate["dataUrl"] === "string" &&
    candidate["dataUrl"].length <= MAX_AVATAR_DATA_URL_LENGTH &&
    SAFE_AVATAR_DATA_URL.test(candidate["dataUrl"]) &&
    typeof candidate["createdAt"] === "string"
  );
}

/** 解析并校验持久化数据；格式损坏或版本不兼容时返回明确错误原因。 */
function parsePersistedPreferences(raw: string | null): UiPreferencesSnapshot {
  const fallback: UiPreferencesSnapshot = {
    schemaVersion: 1,
    theme: "porcelain",
    activeAvatarId: DEFAULT_AVATAR_ID,
    savedAvatars: [],
    inspectorOpen: true,
    layer: "daily",
    storageError: null,
  };

  if (raw === null || raw.trim() === "") {
    return fallback;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ...fallback,
      storageError: `界面偏好本地记录损坏（JSON 解析失败：${detail}），已暂时使用默认外观，可在头像管理中重置修复。`,
    };
  }

  if (typeof parsed !== "object" || parsed === null) {
    return {
      ...fallback,
      storageError: "界面偏好本地记录格式无效（非对象），已暂时使用默认外观。",
    };
  }

  const record = parsed as Record<string, unknown>;
  if (record["schemaVersion"] !== 1) {
    return {
      ...fallback,
      storageError: `界面偏好记录版本不受支持（schemaVersion=${String(record["schemaVersion"])}），已暂时使用默认外观。`,
    };
  }

  const theme = isConsoleTheme(record["theme"]) ? record["theme"] : "porcelain";
  const layer: ConsoleLayer = isConsoleLayer(record["layer"])
    ? record["layer"]
    : "daily";
  const inspectorOpen =
    typeof record["inspectorOpen"] === "boolean" ? record["inspectorOpen"] : true;

  if (!Array.isArray(record["savedAvatars"])) {
    return {
      ...fallback,
      theme,
      layer,
      inspectorOpen,
      storageError: "头像历史记录字段损坏（非数组），已暂时回退默认头像。",
    };
  }

  const savedAvatars: SavedAvatarRecord[] = [];
  for (const item of record["savedAvatars"]) {
    if (!isSavedAvatarRecord(item)) {
      return {
        ...fallback,
        theme,
        layer,
        inspectorOpen,
        storageError: "头像历史记录中存在损坏条目，已回退默认头像；可在头像管理中清理重置。",
      };
    }
    savedAvatars.push(item);
  }

  const rawActiveId =
    typeof record["activeAvatarId"] === "string"
      ? record["activeAvatarId"]
      : DEFAULT_AVATAR_ID;
  const activeExists =
    rawActiveId === DEFAULT_AVATAR_ID ||
    savedAvatars.some((avatar) => avatar.id === rawActiveId);

  return {
    schemaVersion: 1,
    theme,
    layer,
    activeAvatarId: activeExists ? rawActiveId : DEFAULT_AVATAR_ID,
    savedAvatars: savedAvatars.slice(0, MAX_SAVED_AVATARS),
    inspectorOpen,
    storageError: null,
  };
}

/** 值班台外观与头像历史管理器。 */
export class UiPreferencesStore {
  private snapshot: UiPreferencesSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly storage: KeyValueStorage | null;
  private readonly storageKey: string;

  constructor(
    storage: KeyValueStorage | null = defaultBrowserStorage(),
    storageKey = UI_PREFERENCES_STORAGE_KEY,
  ) {
    this.storage = storage;
    this.storageKey = storageKey;
    let raw: string | null = null;
    let readError: string | null = null;

    if (this.storage !== null) {
      try {
        raw = this.storage.getItem(this.storageKey);
      } catch (error) {
        readError =
          error instanceof Error
            ? `读取本地外观偏好失败：${error.message}`
            : "读取本地外观偏好失败。";
      }
    }

    const initial = parsePersistedPreferences(raw);
    this.snapshot =
      readError !== null ? { ...initial, storageError: readError } : initial;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): UiPreferencesSnapshot => this.snapshot;

  /** 切换界面主题并落盘。 */
  setTheme(theme: ConsoleTheme): void {
    if (!isConsoleTheme(theme) || this.snapshot.theme === theme) return;
    this.commit({ ...this.snapshot, theme });
  }

  /** 切换日常交流层 / 开发者观测层并落盘。 */
  setLayer(layer: ConsoleLayer): void {
    if (!isConsoleLayer(layer) || this.snapshot.layer === layer) return;
    this.commit({ ...this.snapshot, layer });
  }

  /** 展开或收起右侧管家侧栏。 */
  setInspectorOpen(open: boolean): void {
    if (this.snapshot.inspectorOpen === open) return;
    this.commit({ ...this.snapshot, inspectorOpen: open });
  }

  /** 选用默认头像或某条已保存的历史头像。 */
  selectAvatar(avatarId: string): void {
    const valid =
      avatarId === DEFAULT_AVATAR_ID ||
      this.snapshot.savedAvatars.some((item) => item.id === avatarId);
    if (!valid) {
      throw new Error("所选头像记录不存在。");
    }
    if (this.snapshot.activeAvatarId === avatarId) return;
    this.commit({ ...this.snapshot, activeAvatarId: avatarId });
  }

  /**
   * 保存新上传的头像并立即设为当前头像。
   *
   * 相同图片内容会自动去重并刷新名称与排序，不会重复堆积多条相同记录。
   */
  saveUploadedAvatar(input: {
    readonly name?: string;
    readonly dataUrl: string;
    readonly now?: Date;
  }): SavedAvatarRecord {
    const dataUrl = input.dataUrl.trim();
    if (!SAFE_AVATAR_DATA_URL.test(dataUrl)) {
      throw new Error("头像格式不受支持，请选择 PNG、JPG、WebP 或 GIF 图片。");
    }
    if (dataUrl.length > MAX_AVATAR_DATA_URL_LENGTH) {
      throw new Error("头像图片体积过大，请选择更清晰紧凑的图片后重试。");
    }

    const cleanName = sanitizeAvatarName(input.name);
    const createdAt = (input.now ?? new Date()).toISOString();
    const existing = this.snapshot.savedAvatars.find(
      (item) => item.dataUrl === dataUrl,
    );

    if (existing) {
      const updated: SavedAvatarRecord = {
        ...existing,
        name: input.name?.trim() ? cleanName : existing.name,
        createdAt,
      };
      const rest = this.snapshot.savedAvatars.filter(
        (item) => item.id !== existing.id,
      );
      this.commit({
        ...this.snapshot,
        activeAvatarId: updated.id,
        savedAvatars: [updated, ...rest].slice(0, MAX_SAVED_AVATARS),
      });
      return updated;
    }

    const record: SavedAvatarRecord = {
      id: `avatar-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      name: cleanName,
      dataUrl,
      createdAt,
    };

    const nextAvatars = [record, ...this.snapshot.savedAvatars].slice(
      0,
      MAX_SAVED_AVATARS,
    );
    this.commit({
      ...this.snapshot,
      activeAvatarId: record.id,
      savedAvatars: nextAvatars,
    });
    return record;
  }

  /** 修改某条历史头像的备注名称。 */
  renameAvatar(avatarId: string, name: string): void {
    const target = this.snapshot.savedAvatars.find((item) => item.id === avatarId);
    if (!target) {
      throw new Error("找不到要修改名称的头像记录。");
    }
    const cleanName = sanitizeAvatarName(name);
    const nextAvatars = this.snapshot.savedAvatars.map((item) =>
      item.id === avatarId ? { ...item, name: cleanName } : item,
    );
    this.commit({ ...this.snapshot, savedAvatars: nextAvatars });
  }

  /** 删除一条已保存的头像记录；若正在使用则自动回退至默认头像。 */
  deleteAvatar(avatarId: string): void {
    if (avatarId === DEFAULT_AVATAR_ID) {
      throw new Error("默认头像不可删除。");
    }
    const nextAvatars = this.snapshot.savedAvatars.filter(
      (item) => item.id !== avatarId,
    );
    if (nextAvatars.length === this.snapshot.savedAvatars.length) {
      return;
    }
    const nextActive =
      this.snapshot.activeAvatarId === avatarId
        ? DEFAULT_AVATAR_ID
        : this.snapshot.activeAvatarId;
    this.commit({
      ...this.snapshot,
      activeAvatarId: nextActive,
      savedAvatars: nextAvatars,
    });
  }

  /** 当本地记录损坏时，显式重置为干净的 v1 默认状态。 */
  resetCorruptedStorage(): void {
    const clean: UiPreferencesSnapshot = {
      schemaVersion: 1,
      theme: this.snapshot.theme,
      layer: this.snapshot.layer,
      activeAvatarId: DEFAULT_AVATAR_ID,
      savedAvatars: [],
      inspectorOpen: this.snapshot.inspectorOpen,
      storageError: null,
    };
    this.commit(clean, { allowOverwriteCorrupted: true });
  }

  private commit(
    next: UiPreferencesSnapshot,
    options: { readonly allowOverwriteCorrupted?: boolean } = {},
  ): void {
    // 本地存在未清理的损坏记录时，普通主题/侧栏切换绝不覆盖原损坏数据，
    // 只有显式 resetCorruptedStorage() 才允许覆写恢复。
    if (
      this.snapshot.storageError !== null &&
      options.allowOverwriteCorrupted !== true
    ) {
      this.snapshot = {
        ...next,
        storageError: this.snapshot.storageError,
      };
      for (const listener of this.listeners) listener();
      return;
    }

    let storageError: string | null = null;
    if (this.storage !== null) {
      const payload: PersistedUiPreferencesV1 = {
        schemaVersion: 1,
        theme: next.theme,
        activeAvatarId: next.activeAvatarId,
        savedAvatars: next.savedAvatars,
        inspectorOpen: next.inspectorOpen,
        layer: next.layer,
      };
      try {
        this.storage.setItem(this.storageKey, JSON.stringify(payload));
      } catch (error) {
        storageError =
          error instanceof Error
            ? `保存外观或头像记录失败：${error.message}`
            : "保存外观或头像记录失败（可能超出本地存储配额）。";
        this.snapshot = {
          ...this.snapshot,
          storageError,
        };
        for (const listener of this.listeners) listener();
        return;
      }
    }

    this.snapshot = {
      ...next,
      storageError,
    };
    for (const listener of this.listeners) listener();
  }
}

/** 解析当前应渲染的头像图片地址。 */
export function resolveActiveAvatarSrc(
  prefs: Pick<UiPreferencesSnapshot, "activeAvatarId" | "savedAvatars">,
  hd = false,
): string {
  if (prefs.activeAvatarId !== DEFAULT_AVATAR_ID) {
    const matched = prefs.savedAvatars.find(
      (item) => item.id === prefs.activeAvatarId,
    );
    if (matched) return matched.dataUrl;
  }
  return hd ? DEFAULT_AVATAR_HD_SRC : DEFAULT_AVATAR_SRC;
}

function sanitizeAvatarName(raw?: string): string {
  const trimmed = (raw ?? "").trim().replace(/\.[a-zA-Z0-9]{2,5}$/u, "").trim();
  if (!trimmed) return "自定义头像";
  return trimmed.slice(0, 24);
}

function defaultBrowserStorage(): KeyValueStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

let sharedStore: UiPreferencesStore | null = null;

/** 获取全局单例外观与头像偏好 store。 */
export function getUiPreferencesStore(): UiPreferencesStore {
  if (sharedStore === null) {
    sharedStore = new UiPreferencesStore();
  }
  return sharedStore;
}

/** React 订阅界面主题与头像记录。 */
export function useUiPreferences(
  store: UiPreferencesStore = getUiPreferencesStore(),
): UiPreferencesSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
