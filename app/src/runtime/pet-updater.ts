import { spawn } from "node:child_process";
import { createWriteStream, existsSync, readdirSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  PetStartupError,
  isValidPetInstall,
  managedPetRoot,
  readPetVersionFile,
  writePetState,
  type PetInstall,
} from "./pet-install.js";
import { isPetVersionNewer, isValidPetVersion, normalizePetVersion } from "./pet-version.js";

/** GitHub Release 的稳定接口；可通过环境变量覆盖，便于镜像或测试。 */
const DEFAULT_RELEASE_API = "https://api.github.com/repos/PC2005-cloud/dsh-pet/releases/latest";

/** 固定资产名；与 dsh-pet 的发版流水线一致。 */
const PET_ASSET_NAME = "dsh-pet-win-x64.zip";

/** 在线更新日志出口。 */
type PetUpdateLog = (level: "info" | "warn" | "error", message: string) => void;

/** 后台检查桌宠更新的选项。 */
export interface PetUpdateOptions {
  readonly dataDir: string;
  readonly currentVersion: string;
  /** 当前运行的桌宠安装目录；用于识别 Kotana 定制构建。 */
  readonly currentRoot: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly log: PetUpdateLog;
}

/** GitHub Release 中本应用需要的最小字段。 */
interface PetRelease {
  readonly version: string;
  readonly assetUrl: string;
}

/**
 * 生产环境后台检查更新。
 *
 * 不在启动路径上等待下载：发现新版本后只把新目录放进 `pet/pending`，
 * 下次 Kotana 启动时在启动桌宠前原子切换。
 */
export async function checkForPetUpdateInBackground(options: PetUpdateOptions): Promise<void> {
  const env = options.env ?? process.env;
  if (env.KOTANA_PET_UPDATE?.trim() === "off") return;

  // 上游安装包里没有值班台一级菜单补丁；直接覆盖会让桌宠菜单回到原样。
  // 配置了自定义更新源（例如维护自己的 fork）时仍允许更新。
  if (!env.KOTANA_PET_UPDATE_API?.trim() && hasKotanaPatches(options.currentRoot)) {
    options.log("info", "当前桌宠包含 Kotana 定制菜单，跳过上游在线更新。");
    return;
  }

  const current = normalizePetVersion(options.currentVersion);
  if (!current || current === "unknown") return;

  const release = await fetchLatestRelease(env);
  if (!isPetVersionNewer(release.version, current)) {
    options.log("info", `桌宠已是最新版本：${current}`);
    return;
  }

  const pending = join(options.dataDir, "pet", "pending", release.version);
  if (isValidPetInstall(pending)) {
    options.log("info", `桌宠 ${release.version} 已在待更新目录，等待下次启动切换。`);
    return;
  }

  options.log("info", `发现桌宠新版本 ${release.version}，开始后台下载。`);
  await downloadAndStageUpdate(options.dataDir, release, options.log, env);
  options.log("info", `桌宠 ${release.version} 已下载，下次启动生效。`);
}

/**
 * 在启动桌宠前应用已经下载好的更新。
 *
 * 只接受版本号更高且目录完整的 pending；切换失败时回滚到原版本，
 * 保证 Kotana 至少还有一个可启动的表达出口。
 */
export async function applyPendingPetUpdate(
  dataDir: string,
  current: PetInstall,
): Promise<PetInstall | undefined> {
  const pendingRoot = join(dataDir, "pet", "pending");
  if (!existsSync(pendingRoot)) return undefined;

  const pending = listPendingInstalls(pendingRoot)
    .filter((item) => isPetVersionNewer(item.version, current.version))
    .sort((left, right) => (isPetVersionNewer(left.version, right.version) ? -1 : 1));

  const next = pending[0];
  if (!next) return undefined;

  const target = managedPetRoot(dataDir, next.version);
  await mkdir(dirname(target), { recursive: true });

  if (isValidPetInstall(target)) {
    await rm(next.root, { recursive: true, force: true });
    await writePetState(dataDir, next.version);
    return {
      root: target,
      exe: join(target, process.platform === "win32" ? "dsh-pet.exe" : "dsh-pet"),
      version: next.version,
      source: "managed",
    };
  }
  await rm(target, { recursive: true, force: true });

  const backup = join(
    dataDir,
    "pet",
    "app",
    `.backup-${normalizePetVersion(current.version)}-${Date.now()}`,
  );
  const canBackup = current.source === "managed" && existsSync(current.root);

  if (canBackup) {
    await rename(current.root, backup);
  }

  try {
    await rename(next.root, target);
    await writePetState(dataDir, next.version);
    if (canBackup) {
      await rm(backup, { recursive: true, force: true });
    }
    return {
      root: target,
      exe: join(target, process.platform === "win32" ? "dsh-pet.exe" : "dsh-pet"),
      version: next.version,
      source: "managed",
    };
  } catch (error) {
    if (canBackup && existsSync(backup) && !existsSync(current.root)) {
      await rename(backup, current.root).catch(() => undefined);
    }
    throw new PetStartupError(
      "PET_INVALID",
      `桌宠更新切换失败，已保留原版本：${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

/** 安装目录里是否存在 Kotana 定制标记（由 app/scripts/pet.mjs 写入）。 */
function hasKotanaPatches(root: string): boolean {
  return existsSync(join(root, "kotana-patches.json"));
}

/** 拉取最新 Release 信息。 */
async function fetchLatestRelease(env: NodeJS.ProcessEnv): Promise<PetRelease> {
  const api = env.KOTANA_PET_UPDATE_API?.trim() || DEFAULT_RELEASE_API;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "kotana-runtime",
  };
  const token = env.KOTANA_PET_GITHUB_TOKEN?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(api, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`查询桌宠最新版本失败：HTTP ${response.status}`);
  }

  const payload = (await response.json()) as {
    tag_name?: unknown;
    assets?: Array<{ name?: unknown; browser_download_url?: unknown }>;
  };
  const tag = typeof payload.tag_name === "string" ? payload.tag_name : "";
  const version = normalizePetVersion(tag);
  if (!isValidPetVersion(version)) {
    throw new Error(`桌宠最新版本响应的 tag_name 非法：${tag}`);
  }

  const asset = payload.assets?.find((item) => item.name === PET_ASSET_NAME);
  const assetUrl =
    typeof asset?.browser_download_url === "string" ? asset.browser_download_url : "";
  if (!assetUrl || !isAllowedDownloadUrl(assetUrl)) {
    throw new Error(`桌宠 Release ${tag} 缺少合法资产地址 ${PET_ASSET_NAME}。`);
  }

  return { version, assetUrl };
}

/** 只允许 https（以及本机测试回环 http），防止 SSRF 与明文传输。 */
function isAllowedDownloadUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") {
      return true;
    }
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "::1")
    );
  } catch {
    return false;
  }
}

/** 下载 zip 并根据目录结构放进 pending。 */
async function downloadAndStageUpdate(
  dataDir: string,
  release: PetRelease,
  log: PetUpdateLog,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const downloads = join(dataDir, "pet", "downloads");
  const zip = join(downloads, `${release.version}.zip`);
  const extractDir = join(downloads, `extract-${release.version}-${process.pid}`);
  await mkdir(downloads, { recursive: true });
  await rm(extractDir, { recursive: true, force: true });

  try {
    await downloadFile(release.assetUrl, zip, env);
    log("info", `桌宠更新包已下载：${zip}`);
    await extractZip(zip, extractDir);

    const extracted = findExtractedApp(extractDir, release.version);
    if (!extracted) {
      throw new Error("更新包解压后没有找到完整的桌宠目录。");
    }

    const pendingRoot = join(dataDir, "pet", "pending");
    const pendingDir = join(pendingRoot, release.version);
    await rm(pendingDir, { recursive: true, force: true });
    await mkdir(pendingRoot, { recursive: true });
    await rename(extracted, pendingDir);
    await writeFile(
      join(pendingDir, "version.json"),
      `${JSON.stringify({ version: release.version }, null, 2)}\n`,
      "utf8",
    );
  } finally {
    await rm(extractDir, { recursive: true, force: true }).catch(() => undefined);
    await rm(zip, { force: true }).catch(() => undefined);
  }
}

/** 流式下载，避免把几百 MB 的更新包一次性读进内存；跨域重定向时剥离 Authorization。 */
async function downloadFile(
  url: string,
  destination: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  if (!isAllowedDownloadUrl(url)) {
    throw new Error(`拒绝下载非法的桌宠更新地址：${url}`);
  }

  const initialOrigin = new URL(url).origin;
  const token = env.KOTANA_PET_GITHUB_TOKEN?.trim();
  let currentUrl = url;
  let response: Response | undefined;

  for (let hop = 0; hop < 5; hop += 1) {
    const headers: Record<string, string> = { "User-Agent": "kotana-runtime" };
    // 仅在同源时附带 token，避免 302 跳转到第三方存储时泄露 GitHub Token。
    if (token && new URL(currentUrl).origin === initialOrigin) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(currentUrl, {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(10 * 60_000),
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) {
        throw new Error(`下载桌宠更新重定向缺少 Location：HTTP ${res.status}`);
      }
      const nextUrl = new URL(location, currentUrl).toString();
      if (!isAllowedDownloadUrl(nextUrl)) {
        throw new Error(`拒绝跳转到非法的桌宠更新地址：${nextUrl}`);
      }
      currentUrl = nextUrl;
      continue;
    }

    response = res;
    break;
  }

  if (!response || !response.ok || !response.body) {
    throw new Error(`下载桌宠更新失败：HTTP ${response?.status ?? "redirect_limit"}`);
  }

  await mkdir(dirname(destination), { recursive: true });
  await pipeline(
    Readable.fromWeb(response.body as unknown as import("node:stream/web").ReadableStream<Uint8Array>),
    createWriteStream(destination),
  );
}

/** 使用 Windows 自带 PowerShell 解压 zip。 */
async function extractZip(zip: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true });
  const script = `Expand-Archive -LiteralPath ${powershellQuote(zip)} -DestinationPath ${powershellQuote(
    destination,
  )} -Force`;

  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    const errors: string[] = [];
    child.stderr?.on("data", (chunk: Buffer) => errors.push(chunk.toString("utf8")));
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`解压桌宠更新失败（退出码 ${String(code)}）：${errors.join("").trim()}`));
    });
  });
}

/** 在解压目录中定位真正的桌宠目录。 */
function findExtractedApp(extractDir: string, version: string): string | undefined {
  const expected = join(extractDir, `dsh-pet-${version}-win-x64`);
  if (isValidPetInstall(expected)) return expected;

  for (const name of readdirSync(extractDir)) {
    const candidate = join(extractDir, name);
    if (isValidPetInstall(candidate)) return candidate;
  }

  return undefined;
}

/** 列出 pending 下可用的安装。 */
function listPendingInstalls(
  pendingRoot: string,
): Array<{ readonly root: string; readonly version: string }> {
  const result: Array<{ readonly root: string; readonly version: string }> = [];
  for (const name of readdirSync(pendingRoot)) {
    const root = join(pendingRoot, name);
    const version = readPetVersionFile(join(root, "version.json")) ?? normalizePetVersion(name);
    if (isValidPetInstall(root) && version) result.push({ root, version });
  }
  return result;
}

/** 转义 PowerShell 单引号字符串。 */
function powershellQuote(value: string): string {
  return `'${value.replace(/'/gu, "''")}'`;
}
