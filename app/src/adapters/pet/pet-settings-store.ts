import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { PetSettings, PetSettingsPatch } from "./kotana-pet-process.js";

/** 默认桌宠业务偏好。 */
export const DEFAULT_PET_SETTINGS: PetSettings = {
  schemaVersion: 1,
  skinId: "deepseek",
  skinMode: "manual",
  layerMode: "topmost",
  scale: 1.0,
  position: { x: null, y: null, monitor: null },
  locked: false,
  confineToScreen: true,
  casualEnabled: true,
  walkEnabled: false,
  sleepAfterMinutes: 0,
  muted: false,
  volume: 0.8,
};

/**
 * 宿主侧桌宠偏好文件存储（`<dataDir>/pet.json`）。
 *
 * 桌宠进程本身不写业务数据，所有用户偏好与拖拽位置均由宿主统一持久化，
 * 下次启动时通过 `settings.apply` 下发给桌宠。
 */
export class PetSettingsStore {
  readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = join(dataDir, "pet.json");
  }

  /** 读取偏好；文件不存在时返回默认值；损坏时抛出明确错误不静默吞掉。 */
  async load(): Promise<PetSettings> {
    if (!existsSync(this.filePath)) {
      return { ...DEFAULT_PET_SETTINGS, position: { ...DEFAULT_PET_SETTINGS.position } };
    }
    const raw = await readFile(this.filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<PetSettings>;
    return normalizePetSettings(parsed);
  }

  /** 增量合并并原子写入 `<dataDir>/pet.json`。 */
  async update(patch: PetSettingsPatch): Promise<PetSettings> {
    const current = await this.load().catch(() => ({
      ...DEFAULT_PET_SETTINGS,
      position: { ...DEFAULT_PET_SETTINGS.position },
    }));
    const next = normalizePetSettings({
      ...current,
      ...patch,
      position: patch.position
        ? {
            x: patch.position.x ?? current.position.x,
            y: patch.position.y ?? current.position.y,
            monitor: patch.position.monitor ?? current.position.monitor,
          }
        : current.position,
    });
    await this.save(next);
    return next;
  }

  /** 原子写入完整偏好。 */
  async save(settings: PetSettings): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    await writeFile(tmpPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
    await rename(tmpPath, this.filePath);
  }
}

function normalizePetSettings(raw: Partial<PetSettings>): PetSettings {
  const skinId =
    typeof raw.skinId === "string" && raw.skinId.trim()
      ? raw.skinId.trim()
      : DEFAULT_PET_SETTINGS.skinId;
  const skinMode =
    raw.skinMode === "follow-provider" ? "follow-provider" : "manual";
  const layerMode =
    raw.layerMode === "normal" || raw.layerMode === "bottom"
      ? raw.layerMode
      : "topmost";
  const scale =
    typeof raw.scale === "number" && Number.isFinite(raw.scale)
      ? Math.max(0.4, Math.min(3.0, raw.scale))
      : DEFAULT_PET_SETTINGS.scale;
  const volume =
    typeof raw.volume === "number" && Number.isFinite(raw.volume)
      ? Math.max(0, Math.min(1, raw.volume))
      : DEFAULT_PET_SETTINGS.volume;
  const pos = raw.position;
  return {
    schemaVersion: 1,
    skinId,
    skinMode,
    layerMode,
    scale,
    position: {
      x: typeof pos?.x === "number" && Number.isFinite(pos.x) ? Math.round(pos.x) : null,
      y: typeof pos?.y === "number" && Number.isFinite(pos.y) ? Math.round(pos.y) : null,
      monitor: typeof pos?.monitor === "string" && pos.monitor.trim() ? pos.monitor : null,
    },
    locked: typeof raw.locked === "boolean" ? raw.locked : DEFAULT_PET_SETTINGS.locked,
    confineToScreen:
      typeof raw.confineToScreen === "boolean"
        ? raw.confineToScreen
        : DEFAULT_PET_SETTINGS.confineToScreen,
    casualEnabled:
      typeof raw.casualEnabled === "boolean"
        ? raw.casualEnabled
        : DEFAULT_PET_SETTINGS.casualEnabled,
    walkEnabled:
      typeof raw.walkEnabled === "boolean"
        ? raw.walkEnabled
        : DEFAULT_PET_SETTINGS.walkEnabled,
    sleepAfterMinutes:
      typeof raw.sleepAfterMinutes === "number" &&
      Number.isFinite(raw.sleepAfterMinutes)
        ? Math.max(0, Math.min(240, Math.round(raw.sleepAfterMinutes)))
        : DEFAULT_PET_SETTINGS.sleepAfterMinutes,
    muted: typeof raw.muted === "boolean" ? raw.muted : DEFAULT_PET_SETTINGS.muted,
    volume,
  };
}
