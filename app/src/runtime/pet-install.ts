import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { comparePetVersions, isPetVersionNewer, normalizePetVersion } from "./pet-version.js";

/** 桌宠安装来源；用于日志和版本检测。 */
export type PetInstallSource = "env" | "development" | "bundled" | "managed";

/** 一个可直接启动的桌宠安装目录。 */
export interface PetInstall {
  /** 包含 dsh-pet.exe 的目录。 */
  readonly root: string;
  /** 桌宠可执行文件。 */
  readonly exe: string;
  /** 安装版本。 */
  readonly version: string;
  /** 安装来源。 */
  readonly source: PetInstallSource;
}

/** 桌宠启动失败的分类；调用方据此决定提示语。 */
export type PetFailureCode =
  | "PET_UNSUPPORTED_PLATFORM"
  | "PET_NOT_BUILT"
  | "PET_SOURCE_MISSING"
  | "PET_SOURCE_UPDATED"
  | "PET_INVALID"
  | "PET_BUNDLE_MISSING"
  | "PET_LAUNCH_FAILED"
  | "PET_RUNTIME_EXITED";

/** 桌宠启动/校验失败；message 直接面向用户。 */
export class PetStartupError extends Error {
  readonly code: PetFailureCode;

  constructor(code: PetFailureCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PetStartupError";
    this.code = code;
  }
}

/** 桌宠写入数据目录的状态文件。 */
interface PetState {
  readonly version: string;
  readonly updatedAt: string;
}

/** 当前平台下的桌宠可执行文件名。 */
export function petExecutableName(): string {
  return process.platform === "win32" ? "dsh-pet.exe" : "dsh-pet";
}

/** 判断目录是否是完整的 Electron 桌宠安装。 */
export function isValidPetInstall(root: string): boolean {
  return (
    existsSync(join(root, petExecutableName())) &&
    existsSync(join(root, "resources", "app.asar"))
  );
}

/** 读取版本标记文件；支持 JSON `{ "version": "..." }` 和纯文本。 */
export function readPetVersionFile(file: string): string | undefined {
  if (!existsSync(file)) return undefined;

  try {
    const text = readFileSync(file, "utf8").trim();
    if (!text) return undefined;
    if (text.startsWith("{")) {
      const parsed = JSON.parse(text) as { version?: unknown };
      return typeof parsed.version === "string" && parsed.version.trim()
        ? normalizePetVersion(parsed.version)
        : undefined;
    }
    return normalizePetVersion(text);
  } catch {
    return undefined;
  }
}

/** 读取 dsh-pet 源码的 package.json 版本。 */
export function readSourceVersion(sourceDir: string): string | undefined {
  return readPetVersionFile(join(sourceDir, "package.json"));
}

/** 从模块位置向上查找仓库根目录。 */
export function resolveRepoRoot(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.KOTANA_REPO_ROOT?.trim();
  if (override) return resolve(override);

  const starts = [process.cwd(), dirname(fileURLToPath(import.meta.url))];
  for (const start of starts) {
    let current = resolve(start);
    for (let depth = 0; depth < 8; depth += 1) {
      if (existsSync(join(current, "surfaces", "dsh-pet-main", "dsh-pet", "package.json"))) {
        return current;
      }
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  // 编译产物位于 app/dist/runtime，向上三级就是仓库根。
  return resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
}

/**
 * 解析开发环境的桌宠安装。
 *
 * 这里只做校验；缺失或版本过期时由 PetRuntime 触发一次 `pet:build`，
 * 构建脚本会优先使用本地源码，本地没有时再按 pet.source.json 拉取。
 */
export function resolveDevelopmentPet(env: NodeJS.ProcessEnv = process.env): PetInstall {
  if (process.platform !== "win32") {
    throw new PetStartupError("PET_UNSUPPORTED_PLATFORM", "当前只支持 Windows 桌宠。");
  }

  const sourceDir =
    env.KOTANA_PET_SOURCE_DIR?.trim() ||
    join(resolveRepoRoot(env), "surfaces", "dsh-pet-main", "dsh-pet");

  if (!existsSync(join(sourceDir, "package.json"))) {
    throw new PetStartupError(
      "PET_SOURCE_MISSING",
      `本地没有桌宠源码：${sourceDir}。自动打包开启时会按 pet.source.json 拉取；关闭自动打包时请手动准备 dsh-pet-main。`,
    );
  }

  const appRoot = join(sourceDir, "dist-app", "win-unpacked");
  const marker = join(sourceDir, "dist-app", "version.json");
  const sourceVersion = readSourceVersion(sourceDir);
  const builtVersion = readPetVersionFile(marker);

  if (!isValidPetInstall(appRoot) || !builtVersion) {
    throw new PetStartupError(
      "PET_NOT_BUILT",
      "本地桌宠尚未打包。请先在仓库根目录执行一次 `pnpm pet:build`。",
    );
  }

  if (sourceVersion && builtVersion !== sourceVersion) {
    throw new PetStartupError(
      "PET_SOURCE_UPDATED",
      `桌宠源码已更新（${builtVersion} -> ${sourceVersion}），请重新执行 \`pnpm pet:build\` 后再启动 Kotana。`,
    );
  }

  return {
    root: appRoot,
    exe: join(appRoot, petExecutableName()),
    version: builtVersion,
    source: "development",
  };
}

/** 解析显式指定的桌宠可执行文件。 */
export function resolveEnvPet(env: NodeJS.ProcessEnv = process.env): PetInstall | undefined {
  const exe = env.KOTANA_PET_EXE?.trim();
  if (!exe) return undefined;

  const root = dirname(resolve(exe));
  if (!existsSync(exe)) {
    throw new PetStartupError("PET_INVALID", `KOTANA_PET_EXE 指向的文件不存在：${exe}`);
  }

  const explicitVersion = env.KOTANA_PET_VERSION?.trim();
  return {
    root,
    exe,
    version: explicitVersion
      ? normalizePetVersion(explicitVersion)
      : (readPetVersionFile(join(root, "version.json")) ?? "unknown"),
    source: "env",
  };
}

/** 解析 Tauri 随包资源中的桌宠。 */
export function resolveBundledPet(env: NodeJS.ProcessEnv = process.env): PetInstall {
  const bundledDir = env.KOTANA_PET_BUNDLED_DIR?.trim();
  if (!bundledDir) {
    throw new PetStartupError(
      "PET_BUNDLE_MISSING",
      "安装包内没有找到桌宠资源，Kotana 无法启动。",
    );
  }

  const appRoot = join(bundledDir, "win-unpacked");
  const version = readPetVersionFile(join(bundledDir, "version.json"));
  if (!isValidPetInstall(appRoot) || !version) {
    throw new PetStartupError(
      "PET_BUNDLE_MISSING",
      `安装包内的桌宠资源不完整：${bundledDir}。`,
    );
  }

  return {
    root: appRoot,
    exe: join(appRoot, petExecutableName()),
    version,
    source: "bundled",
  };
}

/** 生产环境的桌宠安装根目录。 */
export function managedPetRoot(dataDir: string, version: string): string {
  return join(dataDir, "pet", "app", normalizePetVersion(version));
}

/** 生产环境的桌宠状态文件。 */
export function petStateFile(dataDir: string): string {
  return join(dataDir, "pet", "state.json");
}

/** 读取生产环境的激活版本。 */
function readPetState(dataDir: string): PetState | undefined {
  const file = petStateFile(dataDir);
  if (!existsSync(file)) return undefined;

  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<PetState>;
    if (typeof parsed.version !== "string" || !parsed.version.trim()) return undefined;
    return {
      version: normalizePetVersion(parsed.version),
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
    };
  } catch {
    return undefined;
  }
}

/** 写入生产环境的激活版本。 */
export async function writePetState(dataDir: string, version: string): Promise<void> {
  const file = petStateFile(dataDir);
  await mkdir(dirname(file), { recursive: true });
  const state: PetState = {
    version: normalizePetVersion(version),
    updatedAt: new Date().toISOString(),
  };
  await writeFile(file, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

/** 解析已复制到数据目录的桌宠安装。 */
export function resolveManagedPet(dataDir: string): PetInstall | undefined {
  const state = readPetState(dataDir);
  if (!state) return undefined;

  const root = managedPetRoot(dataDir, state.version);
  if (!isValidPetInstall(root)) return undefined;

  return {
    root,
    exe: join(root, petExecutableName()),
    version: state.version,
    source: "managed",
  };
}

/**
 * 保证生产环境存在可写的桌宠安装。
 *
 * 随包资源位于安装目录，升级时不能直接改；首次启动会复制到数据目录，
 * 后续在线更新也只在数据目录内替换。
 */
export async function ensureManagedPet(
  dataDir: string,
  bundled: PetInstall,
): Promise<PetInstall> {
  const existing = resolveManagedPet(dataDir);
  // 安装包升级带来更新的桌宠时，用随包版本覆盖数据目录里的旧副本；
  // 如果数据目录已经通过在线更新拿到更新版本，则保留它。
  if (existing && !isPetVersionNewer(bundled.version, existing.version)) {
    return existing;
  }

  const target = managedPetRoot(dataDir, bundled.version);
  await rm(target, { recursive: true, force: true });
  await mkdir(dirname(target), { recursive: true });
  await cp(bundled.root, target, { recursive: true });
  await writeFile(
    join(target, "version.json"),
    `${JSON.stringify({ version: bundled.version }, null, 2)}\n`,
    "utf8",
  );
  await writePetState(dataDir, bundled.version);

  return {
    root: target,
    exe: join(target, petExecutableName()),
    version: bundled.version,
    source: "managed",
  };
}

/** 计算可以清理的旧版本目录，保留当前版本和最近一个备份。 */
export function listOldManagedPetVersions(dataDir: string, keepVersion: string): string[] {
  const appDir = join(dataDir, "pet", "app");
  if (!existsSync(appDir)) return [];

  const keep = normalizePetVersion(keepVersion);
  const versions: Array<{ version: string; mtime: number }> = [];
  try {
    for (const name of readdirSync(appDir)) {
      const root = join(appDir, name);
      if (!statSync(root).isDirectory() || name.startsWith(".")) continue;
      if (normalizePetVersion(name) === keep) continue;
      const version = readPetVersionFile(join(root, "version.json")) ?? name;
      versions.push({ version, mtime: statSync(root).mtimeMs });
    }
  } catch {
    return [];
  }

  return versions
    .sort((left, right) => comparePetVersions(right.version, left.version))
    .slice(1)
    .map((item) => item.version);
}

/** 删除旧版本目录；失败只返回失败列表，不阻断启动。 */
export async function removeManagedPetVersions(dataDir: string, versions: readonly string[]): Promise<string[]> {
  const failed: string[] = [];
  for (const version of versions) {
    try {
      await rm(managedPetRoot(dataDir, version), { recursive: true, force: true });
    } catch {
      failed.push(version);
    }
  }
  return failed;
}

/** 原子地把新版本目录提升为激活版本。 */
export async function activateManagedPet(dataDir: string, version: string): Promise<PetInstall> {
  const target = managedPetRoot(dataDir, version);
  if (!isValidPetInstall(target)) {
    throw new PetStartupError("PET_INVALID", `桌宠版本目录不完整：${target}`);
  }

  await writePetState(dataDir, version);
  return {
    root: target,
    exe: join(target, petExecutableName()),
    version: normalizePetVersion(version),
    source: "managed",
  };
}
