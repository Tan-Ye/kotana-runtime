/**
 * 从上游仓库 `hunmer/aboutme-pets` 拉取或更新桌宠角色素材到 `surfaces/kotana-pet/skins-upstream/`。
 *
 * 特性与兜底：
 * - `--check`：仅做远端连通性探测与更新检查（不下载）；
 * - Git 模式：先执行 `git ls-remote` 连通性与远端 HEAD 探测（默认 8s 超时），
 *   超时/不可达或无更新内容时直接跳过拉取，不破坏本地现有素材；
 *   克隆/拉取受 `--timeout-ms` 超时保护，首次半拉失败自动清理残缺目录；
 * - HTTP 模式（默认）：同样先探测连通性，按角色增量拉取并跳过已存在 `.webp`，
 *   失败或超时自动清理 `.part` 残余文件，保留本地已有素材。
 *
 * 用法：
 *   node surfaces/kotana-pet/scripts/sync-skins.mjs [--mode http|git] [--check]
 *   node surfaces/kotana-pet/scripts/sync-skins.mjs --mode http --pets dsh,gemini|all [--all-actions]
 *   node surfaces/kotana-pet/scripts/sync-skins.mjs --mode git [--repo <url>] [--branch <name>]
 *   可选项：--connect-timeout-ms <ms>（默认 8000）  --timeout-ms <ms>（默认 120000）  --dir <path>
 *
 * 目标目录已加入 `.gitignore`，不提交进 Kotana 主仓库。
 * 素材受上游许可约束（禁止商用，公开二创须署名），详见 `README.md` 与 `LICENSE`。
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_REPO = "https://github.com/hunmer/aboutme-pets.git";
const DEFAULT_RAW_BASE = "https://raw.githubusercontent.com/hunmer/aboutme-pets";
const DEFAULT_BRANCH = "main";
const DEFAULT_PETS = "dsh,gemini";
const DEFAULT_CONNECT_TIMEOUT_MS = 8_000;
const DEFAULT_TIMEOUT_MS = 120_000;

const here = dirname(fileURLToPath(import.meta.url));
const petRoot = resolve(here, "..");
const defaultTargetDir = join(petRoot, "skins-upstream");

function readFlag(args, flag, fallback) {
  const idx = args.indexOf(flag);
  if (idx === -1) return fallback;
  const val = args[idx + 1];
  if (!val || val.startsWith("--")) {
    throw new Error(`参数 ${flag} 缺少取值`);
  }
  return val;
}

function readPositiveInt(args, flag, fallback) {
  const raw = readFlag(args, flag, String(fallback));
  const num = Number.parseInt(raw, 10);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`参数 ${flag} 必须是正整数，收到：${raw}`);
  }
  return num;
}

function encodeRelPath(rel) {
  return rel
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

/** 运行子进程并附带精确超时中止，避免 git/curl 长时间挂起。 */
function runCommandWithTimeout(bin, args, { cwd, timeoutMs, env, inherit = false }) {
  return new Promise((resolveResult) => {
    const startedAt = Date.now();
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const child = spawn(bin, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // 忽略已退出
      }
    }, timeoutMs);

    if (!inherit) {
      child.stdout?.on("data", (chunk) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
      });
    }

    child.on("error", (err) => {
      clearTimeout(timer);
      resolveResult({
        ok: false,
        timedOut: false,
        code: -1,
        stdout,
        stderr: err.message,
        elapsedMs: Date.now() - startedAt,
      });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      resolveResult({
        ok: !timedOut && code === 0,
        timedOut,
        code: code ?? -1,
        stdout,
        stderr,
        elapsedMs: Date.now() - startedAt,
      });
    });
  });
}

/** 清理目标目录内残留的 `.part` 临时下载文件。 */
function cleanupPartFiles(dir) {
  if (!existsSync(dir)) return;
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== ".git") cleanupPartFiles(full);
      } else if (entry.name.endsWith(".part")) {
        rmSync(full, { force: true });
      }
    }
  } catch {
    // 清理失败不阻断主流程
  }
}

/** 检测指定目录是否包含至少一个可启动桌宠的实际媒体文件。 */
export function hasUsableLocalAssets(targetDir) {
  const petsDir = existsSync(join(targetDir, "pets"))
    ? join(targetDir, "pets")
    : targetDir;
  if (!existsSync(petsDir)) return false;

  const mediaExts = new Set([".webp", ".webm", ".png", ".jpg", ".jpeg", ".gif", ".svg"]);
  const hasMediaInDir = (dir, allowedExts = mediaExts) => {
    if (!existsSync(dir)) return false;
    try {
      return readdirSync(dir, { withFileTypes: true }).some((e) => {
        if (!e.isFile()) return false;
        const lower = e.name.toLowerCase();
        return [...allowedExts].some((ext) => lower.endsWith(ext));
      });
    } catch {
      return false;
    }
  };

  try {
    for (const entry of readdirSync(petsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const petDir = join(petsDir, entry.name);
      if (existsSync(join(petDir, "manifest.json"))) {
        if (hasMediaInDir(join(petDir, "spritesheet"), new Set([".webp"]))) {
          return true;
        }
      } else if (existsSync(join(petDir, "skin.json"))) {
        if (
          hasMediaInDir(petDir) ||
          hasMediaInDir(join(petDir, "webm")) ||
          hasMediaInDir(join(petDir, "images"))
        ) {
          return true;
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}

/** 探测 Git 远端连通性并读取目标分支最新 commit SHA。 */
async function probeGitRemote(repoUrl, branch, connectTimeoutMs) {
  const res = await runCommandWithTimeout(
    "git",
    ["ls-remote", "--heads", repoUrl, branch],
    {
      cwd: petRoot,
      timeoutMs: connectTimeoutMs,
      env: { GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "" },
    },
  );
  if (!res.ok) {
    const reason = res.timedOut
      ? `连接超时（>${connectTimeoutMs}ms）`
      : res.stderr.trim() || `git 退出码 ${res.code}`;
    return { reachable: false, sha: null, elapsedMs: res.elapsedMs, reason };
  }
  const line = res.stdout
    .split(/\r?\n/u)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  const sha = line ? line.split(/\s+/u)[0] : null;
  return { reachable: true, sha, elapsedMs: res.elapsedMs, reason: null };
}

/** 读取本地仓库当前 HEAD SHA。 */
async function readLocalGitHead(targetDir) {
  if (!existsSync(join(targetDir, ".git"))) return null;
  const res = await runCommandWithTimeout("git", ["rev-parse", "HEAD"], {
    cwd: targetDir,
    timeoutMs: 5_000,
  });
  return res.ok ? res.stdout.trim() || null : null;
}

async function syncViaGit({
  repoUrl,
  branch,
  targetDir,
  petsFilter,
  checkOnly,
  connectTimeoutMs,
  timeoutMs,
}) {
  const localAssets = hasUsableLocalAssets(targetDir);
  console.log(`[sync-skins] Git 连接探测：${repoUrl} (${branch})，超时 ${connectTimeoutMs}ms ...`);
  const probe = await probeGitRemote(repoUrl, branch, connectTimeoutMs);

  if (!probe.reachable) {
    console.warn(`[sync-skins] Git 不可达或超时（${probe.elapsedMs}ms）：${probe.reason}`);
    if (localAssets) {
      console.warn("[sync-skins] 已跳过拉取，继续保留本地现有桌宠素材。");
    } else {
      console.warn("[sync-skins] 已跳过拉取；当前本地无可用素材，桌宠将不会启动。");
    }
    return;
  }

  const remoteShort = probe.sha ? probe.sha.slice(0, 8) : "(未知)";
  const localHead = await readLocalGitHead(targetDir);
  const localShort = localHead ? localHead.slice(0, 8) : null;
  console.log(`[sync-skins] Git 连接正常（${probe.elapsedMs}ms），远端 HEAD=${remoteShort}`);

  const sparsePets =
    petsFilter && petsFilter !== "all"
      ? petsFilter
          .split(",")
          .map((s) => s.trim().replace(/-pet$/i, ""))
          .filter(Boolean)
      : [];

  if (localHead && probe.sha && localHead === probe.sha && sparsePets.length === 0) {
    console.log(`[sync-skins] 本地已是最新（${localShort}），无更新内容，跳过拉取。`);
    return;
  }

  if (checkOnly) {
    if (!localHead) {
      console.log("[sync-skins] 检查完成：本地尚未通过 Git 拉取素材。");
    } else if (localHead === probe.sha) {
      console.log(`[sync-skins] 检查完成：已是最新（${localShort}），无更新。`);
    } else {
      console.log(
        `[sync-skins] 检查完成：发现更新（本地 ${localShort} -> 远端 ${remoteShort}）。`,
      );
    }
    return;
  }

  const gitEnv = { GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "" };

  if (!existsSync(join(targetDir, ".git"))) {
    if (sparsePets.length > 0) {
      const sparsePaths = sparsePets.map((id) => `pets/${id}`);
      console.log(
        `[sync-skins] Git 稀疏浅克隆（仅 ${sparsePaths.join(", ")}）：${repoUrl} (${branch}) -> ${targetDir}`,
      );
      const cloneRes = await runCommandWithTimeout(
        "git",
        [
          "clone",
          "--depth",
          "1",
          "--filter=blob:none",
          "--no-checkout",
          "--branch",
          branch,
          repoUrl,
          targetDir,
        ],
        { cwd: petRoot, timeoutMs, env: gitEnv, inherit: true },
      );
      if (!cloneRes.ok) {
        const reason = cloneRes.timedOut
          ? `拉取超时（>${timeoutMs}ms）`
          : `git clone 退出码 ${cloneRes.code}`;
        console.warn(`[sync-skins] 稀疏克隆未完成（${reason}），清理残缺目录并跳过。`);
        if (!localAssets) {
          try {
            rmSync(targetDir, { recursive: true, force: true });
          } catch {
            // 忽略清理失败
          }
        }
        return;
      }

      const sparseInit = await runCommandWithTimeout(
        "git",
        ["sparse-checkout", "init", "--cone"],
        { cwd: targetDir, timeoutMs: 15_000, env: gitEnv, inherit: true },
      );
      const sparseSet = sparseInit.ok
        ? await runCommandWithTimeout(
            "git",
            ["sparse-checkout", "set", ...sparsePaths],
            { cwd: targetDir, timeoutMs: 15_000, env: gitEnv, inherit: true },
          )
        : sparseInit;
      const checkoutRes = sparseSet.ok
        ? await runCommandWithTimeout("git", ["checkout", branch], {
            cwd: targetDir,
            timeoutMs,
            env: gitEnv,
            inherit: true,
          })
        : sparseSet;

      if (!checkoutRes.ok) {
        const reason = checkoutRes.timedOut
          ? `检出超时（>${timeoutMs}ms）`
          : `git checkout 退出码 ${checkoutRes.code}`;
        console.warn(`[sync-skins] 稀疏检出未完成（${reason}），清理残缺目录并跳过。`);
        if (!localAssets) {
          try {
            rmSync(targetDir, { recursive: true, force: true });
          } catch {
            // 忽略清理失败
          }
        }
        return;
      }
    } else {
      console.log(`[sync-skins] Git 浅克隆：${repoUrl} (${branch}) -> ${targetDir}`);
      const cloneRes = await runCommandWithTimeout(
        "git",
        ["clone", "--depth", "1", "--branch", branch, repoUrl, targetDir],
        { cwd: petRoot, timeoutMs, env: gitEnv, inherit: true },
      );
      if (!cloneRes.ok) {
        const reason = cloneRes.timedOut
          ? `拉取超时（>${timeoutMs}ms）`
          : `git clone 退出码 ${cloneRes.code}`;
        console.warn(`[sync-skins] 首次克隆未完成（${reason}），清理残缺目录并跳过。`);
        if (!localAssets) {
          try {
            rmSync(targetDir, { recursive: true, force: true });
          } catch {
            // 忽略清理失败
          }
        }
        return;
      }
    }
  } else {
    if (sparsePets.length > 0) {
      const sparsePaths = sparsePets.map((id) => `pets/${id}`);
      const hasSparse = existsSync(join(targetDir, ".git", "info", "sparse-checkout"));
      if (hasSparse) {
        await runCommandWithTimeout(
          "git",
          ["sparse-checkout", "set", ...sparsePaths],
          { cwd: targetDir, timeoutMs: 15_000, env: gitEnv, inherit: true },
        );
      }
    }

    if (localHead && probe.sha && localHead === probe.sha) {
      console.log(`[sync-skins] 本地已是最新（${localShort}），无更新内容，跳过拉取。`);
      return;
    }

    console.log(`[sync-skins] Git 增量更新：${targetDir}`);
    const pullRes = await runCommandWithTimeout(
      "git",
      ["pull", "--ff-only", "origin", branch],
      { cwd: targetDir, timeoutMs, env: gitEnv, inherit: true },
    );
    if (!pullRes.ok) {
      const reason = pullRes.timedOut
        ? `拉取超时（>${timeoutMs}ms）`
        : `git pull 退出码 ${pullRes.code}`;
      console.warn(`[sync-skins] 更新未完成（${reason}），已跳过并保留本地现有素材。`);
    }
  }
}

async function downloadFile(
  rawBase,
  branch,
  relPath,
  destPath,
  { skipIfExists = true, connectTimeoutMs, timeoutMs } = {},
) {
  if (skipIfExists && existsSync(destPath)) {
    return false;
  }
  const url = `${rawBase}/${branch}/${encodeRelPath(relPath)}`;
  mkdirSync(dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.part`;
  const curlBin = process.platform === "win32" ? "curl.exe" : "curl";
  const connectSec = Math.max(1, Math.ceil((connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS) / 1000));
  const maxSec = Math.max(connectSec, Math.ceil((timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000));

  let lastErr;
  for (let attempt = 0; attempt <= 1; attempt += 1) {
    const res = await runCommandWithTimeout(
      curlBin,
      [
        "-fsSL",
        "--connect-timeout",
        String(connectSec),
        "--max-time",
        String(maxSec),
        "-o",
        tmpPath,
        url,
      ],
      { cwd: petRoot, timeoutMs: (maxSec + 5) * 1000 },
    );
    if (res.ok) {
      renameSync(tmpPath, destPath);
      return true;
    }
    lastErr = res.timedOut
      ? new Error(`超时（>${maxSec}s）`)
      : new Error(res.stderr.trim() || `curl 退出码 ${res.code}`);
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // 忽略临时文件清理失败
    }
  }
  throw new Error(`下载失败 (${url}): ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
}

async function probeHttpRemote(rawBase, branch, connectTimeoutMs) {
  const curlBin = process.platform === "win32" ? "curl.exe" : "curl";
  const connectSec = Math.max(1, Math.ceil(connectTimeoutMs / 1000));
  const url = `${rawBase}/${branch}/pets.json`;
  const res = await runCommandWithTimeout(
    curlBin,
    ["-fsSI", "--connect-timeout", String(connectSec), "--max-time", String(connectSec + 4), url],
    { cwd: petRoot, timeoutMs: connectTimeoutMs + 6_000 },
  );
  if (!res.ok) {
    return {
      reachable: false,
      elapsedMs: res.elapsedMs,
      reason: res.timedOut
        ? `连接超时（>${connectTimeoutMs}ms）`
        : res.stderr.trim() || `curl 退出码 ${res.code}`,
    };
  }
  return { reachable: true, elapsedMs: res.elapsedMs, reason: null };
}

async function syncViaHttp({
  rawBase,
  branch,
  targetDir,
  petsFilter,
  allActions,
  checkOnly,
  connectTimeoutMs,
  timeoutMs,
}) {
  const localAssets = hasUsableLocalAssets(targetDir);
  console.log(`[sync-skins] HTTP 连接探测：${rawBase}/${branch}/pets.json ...`);
  const probe = await probeHttpRemote(rawBase, branch, connectTimeoutMs);
  if (!probe.reachable) {
    console.warn(`[sync-skins] HTTP 不可达或超时（${probe.elapsedMs}ms）：${probe.reason}`);
    if (localAssets) {
      console.warn("[sync-skins] 已跳过拉取，继续保留本地现有桌宠素材。");
    } else {
      console.warn("[sync-skins] 已跳过拉取；当前本地无可用素材，桌宠将不会启动。");
    }
    return;
  }
  console.log(`[sync-skins] HTTP 连接正常（${probe.elapsedMs}ms）。`);
  if (checkOnly) return;

  mkdirSync(targetDir, { recursive: true });
  const petsIndexPath = join(targetDir, "pets.json");
  await downloadFile(rawBase, branch, "pets.json", petsIndexPath, {
    skipIfExists: false,
    connectTimeoutMs,
    timeoutMs,
  });
  const petsIndex = JSON.parse(readFileSync(petsIndexPath, "utf8"));
  const allEntries = Array.isArray(petsIndex.pets) ? petsIndex.pets : [];

  const wantedSet =
    petsFilter === "all"
      ? null
      : new Set(
          petsFilter
            .split(",")
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean),
        );

  const selected = allEntries.filter((entry) => {
    if (!wantedSet) return true;
    const manifestRel = String(entry.manifest ?? "");
    const folder = manifestRel.split("/")[1]?.toLowerCase() ?? "";
    const id = String(entry.id ?? "").toLowerCase();
    const idShort = id.replace(/-pet$/, "");
    return wantedSet.has(folder) || wantedSet.has(id) || wantedSet.has(idShort);
  });

  if (selected.length === 0) {
    throw new Error(`未匹配到任何角色：${petsFilter}`);
  }

  let downloadedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (const entry of selected) {
    const manifestRel = String(entry.manifest ?? "");
    const petDirRel = manifestRel.split("/").slice(0, 2).join("/");
    const petDestDir = join(targetDir, petDirRel);
    mkdirSync(petDestDir, { recursive: true });

    console.log(`[sync-skins] 同步角色：${entry.name} (${petDirRel})`);

    const manifestPath = join(targetDir, manifestRel);
    try {
      await downloadFile(rawBase, branch, manifestRel, manifestPath, {
        skipIfExists: false,
        connectTimeoutMs,
        timeoutMs,
      });
    } catch (err) {
      failedCount += 1;
      console.warn(`  [skip] manifest 跳过：${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

    let actionsData = null;
    if (entry.actions) {
      const actionsRel = String(entry.actions);
      const actionsPath = join(targetDir, actionsRel);
      try {
        await downloadFile(rawBase, branch, actionsRel, actionsPath, {
          skipIfExists: false,
          connectTimeoutMs,
          timeoutMs,
        });
        actionsData = JSON.parse(readFileSync(actionsPath, "utf8"));
      } catch {
        // 个别角色可能没有 actions.json 或超时跳过
      }
    }

    if (entry.cover) {
      try {
        const fetched = await downloadFile(
          rawBase,
          branch,
          String(entry.cover),
          join(targetDir, String(entry.cover)),
          { connectTimeoutMs, timeoutMs },
        );
        if (fetched) downloadedCount += 1;
        else skippedCount += 1;
      } catch {
        // 封面缺失不阻塞
      }
    }

    const animList = [...(Array.isArray(manifest.animations) ? manifest.animations : [])];
    if (allActions && actionsData && Array.isArray(actionsData.animations)) {
      const seen = new Set(animList.map((a) => a.sources?.webp).filter(Boolean));
      for (const anim of actionsData.animations) {
        const webp = anim?.sources?.webp;
        if (webp && !seen.has(webp)) {
          seen.add(webp);
          animList.push(anim);
        }
      }
    }

    const webpRels = [];
    const seenRel = new Set();
    for (const anim of animList) {
      const rel = anim?.sources?.webp;
      if (typeof rel !== "string" || !rel.trim()) continue;
      const fullRel = `${petDirRel}/${rel.replace(/^\.?\//, "")}`;
      if (!seenRel.has(fullRel)) {
        seenRel.add(fullRel);
        webpRels.push(fullRel);
      }
    }

    console.log(`  -> ${allActions ? "全量" : "核心"}动作 ${webpRels.length} 张透明 WebP 精灵表`);

    let cursor = 0;
    const workers = Array.from({ length: Math.min(4, webpRels.length) }, async () => {
      while (cursor < webpRels.length) {
        const idx = cursor++;
        const fullRel = webpRels[idx];
        const destPath = join(targetDir, fullRel);
        try {
          const fetched = await downloadFile(rawBase, branch, fullRel, destPath, {
            connectTimeoutMs,
            timeoutMs,
          });
          if (fetched) {
            downloadedCount += 1;
            process.stdout.write(`  [ok] ${fullRel}\n`);
          } else {
            skippedCount += 1;
          }
        } catch (err) {
          failedCount += 1;
          process.stdout.write(
            `  [skip] ${fullRel}: ${err instanceof Error ? err.message : String(err)}\n`,
          );
        }
      }
    });
    await Promise.all(workers);
  }

  console.log(
    `[sync-skins] 完成：新下载 ${downloadedCount} 个，跳过已存在 ${skippedCount} 个，跳过失败/超时 ${failedCount} 个`,
  );
  if (!hasUsableLocalAssets(targetDir)) {
    console.warn("[sync-skins] 当前本地仍无可用桌宠素材，桌宠启动将自动跳过。");
  } else {
    console.log(`[sync-skins] 皮肤目录：${join(targetDir, "pets")}`);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const mode = readFlag(argv, "--mode", "http");
  const repoUrl = readFlag(argv, "--repo", DEFAULT_REPO);
  const branch = readFlag(argv, "--branch", DEFAULT_BRANCH);
  const targetDir = resolve(readFlag(argv, "--dir", defaultTargetDir));
  const petsFilter = readFlag(argv, "--pets", DEFAULT_PETS);
  const allActions = argv.includes("--all-actions");
  const checkOnly = argv.includes("--check");
  const connectTimeoutMs = readPositiveInt(
    argv,
    "--connect-timeout-ms",
    DEFAULT_CONNECT_TIMEOUT_MS,
  );
  const timeoutMs = readPositiveInt(argv, "--timeout-ms", DEFAULT_TIMEOUT_MS);

  cleanupPartFiles(targetDir);

  if (mode === "git") {
    await syncViaGit({
      repoUrl,
      branch,
      targetDir,
      petsFilter,
      checkOnly,
      connectTimeoutMs,
      timeoutMs,
    });
  } else if (mode === "http") {
    await syncViaHttp({
      rawBase: DEFAULT_RAW_BASE,
      branch,
      targetDir,
      petsFilter,
      allActions,
      checkOnly,
      connectTimeoutMs,
      timeoutMs,
    });
  } else {
    throw new Error(`不支持的 --mode：${mode}（可选 http | git）`);
  }
}

const isMainModule =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
