import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { cp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

/**
 * dsh-pet 本地打包与随包资源准备。
 *
 * 源码位于仓库根目录的 dsh-pet-main；目录缺失时按 pet.source.json 里的固定
 * tag 下载源码到本地缓存，再打包。dsh-pet-main 与缓存都不入 Git。
 */
const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, "..");
const repoRoot = resolve(appRoot, "..");
const sourceRoot = join(repoRoot, "dsh-pet-main", "dsh-pet");
const sourceConfig = join(repoRoot, "pet.source.json");
const cacheRoot = join(repoRoot, ".cache", "pet");
const distApp = join(sourceRoot, "dist-app", "win-unpacked");
const distMarker = join(sourceRoot, "dist-app", "version.json");
const stageRoot = join(appRoot, "resources", "pet");
const stageApp = join(stageRoot, "win-unpacked");
const stageMarker = join(stageRoot, "version.json");

/** 读取 dsh-pet 源码版本。 */
async function readSourceVersion() {
  const text = await readFile(join(sourceRoot, "package.json"), "utf8");
  const parsed = JSON.parse(text);
  if (typeof parsed.version !== "string" || !parsed.version.trim()) {
    throw new Error("dsh-pet/package.json 缺少 version。");
  }
  return parsed.version.trim();
}

/** 读取版本标记。 */
async function readMarker(file) {
  if (!existsSync(file)) return undefined;
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    return typeof parsed.version === "string" ? parsed.version.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** 判断目录是否包含完整 Electron 安装。 */
function isValidApp(root) {
  return (
    existsSync(join(root, "dsh-pet.exe")) &&
    existsSync(join(root, "resources", "app.asar"))
  );
}

/** 定位本机 Electron 解压目录；不存在时提示先准备。 */
function hasLocalElectron() {
  if (process.env.DSH_PET_ELECTRON_DIST && existsSync(process.env.DSH_PET_ELECTRON_DIST)) {
    return true;
  }
  return existsSync(join(process.env.DSH_HOME || join(homedir(), ".dsh"), "electron", "electron.exe"));
}

/** 读取固定源码地址配置。 */
async function readSourceConfig() {
  if (!existsSync(sourceConfig)) {
    throw new Error(`缺少桌宠源码地址配置：${sourceConfig}`);
  }
  const parsed = JSON.parse(await readFile(sourceConfig, "utf8"));
  if (typeof parsed.repo !== "string" || typeof parsed.tag !== "string") {
    throw new Error("pet.source.json 必须包含 repo 和 tag。");
  }
  return {
    repo: parsed.repo.replace(/\/+$/u, ""),
    tag: parsed.tag.trim(),
  };
}

/** 按固定 tag 下载源码；仅在本地 dsh-pet-main 缺失时调用。 */
async function fetchSource() {
  if (existsSync(join(sourceRoot, "package.json"))) return;

  const { repo, tag } = await readSourceConfig();
  const archive = join(cacheRoot, "downloads", `dsh-pet-${tag}.zip`);
  const extractDir = join(cacheRoot, "source", tag);
  const archiveRoot = join(extractDir, "repo");

  console.log(`本地没有桌宠源码，开始下载 ${repo}@${tag}……`);
  await mkdir(dirname(archive), { recursive: true });
  if (!existsSync(archive)) {
    const url = `${repo}/archive/refs/tags/${tag}.zip`;
    console.log(`下载桌宠源码：${url}`);
    await downloadFile(url, archive);
  }

  await rm(archiveRoot, { recursive: true, force: true });
  await mkdir(archiveRoot, { recursive: true });
  await extractZip(archive, archiveRoot);

  const extractedRepo = await findRepoRoot(archiveRoot);
  if (!extractedRepo) {
    throw new Error(`桌宠源码压缩包结构异常：${archive}`);
  }

  await rm(join(repoRoot, "dsh-pet-main"), { recursive: true, force: true });
  await rename(extractedRepo, join(repoRoot, "dsh-pet-main"));
  console.log(`桌宠源码已准备：${sourceRoot}`);
}

/** 在解压目录里找到包含 dsh-pet/package.json 的仓库根。 */
async function findRepoRoot(extractDir) {
  const entries = await readdir(extractDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = join(extractDir, entry.name);
    if (existsSync(join(candidate, "dsh-pet", "package.json"))) return candidate;
    const nested = await findRepoRoot(candidate).catch(() => undefined);
    if (nested) return nested;
  }
  return undefined;
}

/** 下载文件，避免把源码包一次性读进内存。 */
async function downloadFile(url, destination) {
  const response = await fetch(url, {
    redirect: "follow",
    headers: { "User-Agent": "kotana-runtime" },
    signal: AbortSignal.timeout(10 * 60_000),
  });
  if (!response.ok || !response.body) {
    throw new Error(`下载桌宠源码失败：HTTP ${response.status}`);
  }
  await mkdir(dirname(destination), { recursive: true });
  await pipeline(
    Readable.fromWeb(response.body),
    createWriteStream(destination),
  );
}

/** 使用 Windows 自带 PowerShell 解压源码包。 */
async function extractZip(zip, destination) {
  const script = `Expand-Archive -LiteralPath ${powershellQuote(zip)} -DestinationPath ${powershellQuote(
    destination,
  )} -Force`;
  await run("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-Command",
    script,
  ], repoRoot, { shell: false });
}

/** 转义 PowerShell 单引号字符串。 */
function powershellQuote(value) {
  return `'${value.replace(/'/gu, "''")}'`;
}

/**
 * 生成 Windows 图标并修正 electron-builder 配置。
 *
 * electron-builder 在部分 Windows 环境下调用 icon-tool 把 PNG 转 ICO 会失败；
 * 这里直接把 256×256 PNG 包成 ICO，并让配置使用现成图标，绕开转换步骤。
 */
async function ensureWindowsIcon() {
  const png = join(sourceRoot, "assets", "logo.png");
  const ico = join(sourceRoot, "assets", "logo.ico");
  const builderConfig = join(sourceRoot, "electron-builder.yml");
  if (!existsSync(png)) return;

  if (!existsSync(ico)) {
    const pngBytes = await readFile(png);
    const header = Buffer.alloc(6);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(1, 4);

    const entry = Buffer.alloc(16);
    entry[0] = 0;
    entry[1] = 0;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(pngBytes.length, 8);
    entry.writeUInt32LE(22, 12);

    await writeFile(ico, Buffer.concat([header, entry, pngBytes]));
  }

  if (existsSync(builderConfig)) {
    const text = await readFile(builderConfig, "utf8");
    if (/icon:\s*assets\/logo\.png/u.test(text)) {
      await writeFile(
        builderConfig,
        text.replace(/icon:\s*assets\/logo\.png/gu, "icon: assets/logo.ico"),
        "utf8",
      );
    }
  }
}

/** 源码里出现这段注释就说明 asar 素材读取补丁已经打过。 */
const ASAR_READ_FIX_MARKER = "app.asar 内的文件走 createReadStream 会 ENOENT";

/** 插到 sendFile 函数体开头的 asar 素材读取补丁。 */
const ASAR_READ_FIX_BLOCK = [
  "  // Electron 打包后，app.asar 内的文件走 createReadStream 会 ENOENT（同步读取正常），",
  "  // 而桌宠素材都在 asar 里；单个素材只有几百 KB，直接读成 Buffer 再按 Range 切片。",
  "  if (file.includes('.asar')) {",
  "    let body: Buffer;",
  "    try {",
  "      body = readFileSync(file);",
  "    } catch {",
  "      res.destroy();",
  "      return;",
  "    }",
  "    const totalBytes = body.length;",
  "    const decision = parseRange(req.headers.range, totalBytes);",
  "    if (decision === 'unsatisfiable') {",
  "      res.writeHead(416, {",
  "        'content-type': contentType,",
  "        'content-range': `bytes */${totalBytes}`,",
  "        'accept-ranges': 'bytes',",
  "        'cache-control': 'public, max-age=3600',",
  "      });",
  "      res.end();",
  "      return;",
  "    }",
  "    if (decision !== null) {",
  "      res.writeHead(206, {",
  "        'content-type': contentType,",
  "        'content-length': decision.end - decision.start + 1,",
  "        'content-range': `bytes ${decision.start}-${decision.end}/${totalBytes}`,",
  "        'accept-ranges': 'bytes',",
  "        'cache-control': 'public, max-age=3600',",
  "      });",
  "      res.end(body.subarray(decision.start, decision.end + 1));",
  "      return;",
  "    }",
  "    res.writeHead(200, {",
  "      'content-type': contentType,",
  "      'content-length': totalBytes,",
  "      'accept-ranges': 'bytes',",
  "      'cache-control': 'public, max-age=3600',",
  "    });",
  "    res.end(body);",
  "    return;",
  "  }",
].join("\n");

/**
 * 给 dsh-pet 源码补上 asar 素材读取修复。
 *
 * Electron 打包后，app.asar 内的 webm 用 createReadStream 读取会稳定 ENOENT；
 * 桌宠视频通过 /thumb 取 webm，失败后渲染端只报 MEDIA_ERR_SRC_NOT_SUPPORTED。
 * 这里在 sendFile 里对 asar 路径改用 readFileSync，再按 Range 切片。
 *
 * @returns 是否修改了源码；修改后必须重新打包，否则 dist 里仍是旧代码。
 */
async function ensureAsarAssetReadFix() {
  const file = join(sourceRoot, "src", "host", "http.ts");
  if (!existsSync(file)) {
    throw new Error(`找不到 dsh-pet 源码：${file}`);
  }
  const source = await readFile(file, "utf8");
  if (
    source.includes(ASAR_READ_FIX_MARKER) ||
    source.includes("if (file.includes('.asar'))")
  ) {
    return false;
  }

  const importPattern = /import\s*\{([^}]*)\}\s*from\s*['"]node:fs['"];/u;
  const importMatch = source.match(importPattern);
  const signature =
    "export function sendFile(req: IncomingMessage, res: ServerResponse, file: string, contentType: string): void {";
  if (!importMatch || !source.includes(signature)) {
    throw new Error(
      "dsh-pet 源码结构已变化，无法自动打 asar 素材读取补丁；请更新 app/scripts/pet.mjs。",
    );
  }

  let patched = source;
  if (!/\breadFileSync\b/u.test(importMatch[1])) {
    const names = importMatch[1].trim();
    const nextNames = names ? `${names}, readFileSync` : "readFileSync";
    patched = patched.replace(
      importMatch[0],
      `import { ${nextNames} } from "node:fs";`,
    );
  }
  patched = patched.replace(
    signature,
    `${signature}\n${ASAR_READ_FIX_BLOCK}`,
  );
  await writeFile(file, patched, "utf8");
  // 源码变了，旧的 dist 不能再用；删掉版本标记，下一次必定重新打包。
  await rm(distMarker, { force: true });
  console.log("已给 dsh-pet 源码打上 asar 素材读取补丁。");
  return true;
}

/** 运行外部命令并继承输出。 */
async function run(command, args, cwd, options = {}) {
  await new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: "inherit",
      shell: options.shell ?? process.platform === "win32",
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${command} ${args.join(" ")} 退出码 ${String(code)}`));
    });
  });
}

/** 构建 dsh-pet；已构建且版本一致时跳过。 */
async function build(force) {
  await fetchSource();
  const patched = await ensureAsarAssetReadFix();

  const version = await readSourceVersion();
  const builtVersion = await readMarker(distMarker);
  let rebuilt = false;
  if (!force && !patched && builtVersion === version && isValidApp(distApp)) {
    console.log(`桌宠已是 ${version}，跳过打包。`);
  } else {
    rebuilt = true;
    // dsh-pet 自带 pnpm-lock.yaml；优先用它，避免 npm 解析到不兼容的新版本。
    const manager = existsSync(join(sourceRoot, "pnpm-lock.yaml")) ? "pnpm" : "npm";
    const installArgs =
      manager === "pnpm" ? ["install", "--frozen-lockfile"] : ["install", "--no-audit", "--no-fund"];
    const installed = existsSync(join(sourceRoot, "node_modules", ".pnpm"));
    if (!installed) {
      console.log("安装 dsh-pet 依赖……");
      await run(manager, installArgs, sourceRoot);
    }

    if (!hasLocalElectron()) {
      console.log("准备本机 Electron……");
      await run(manager, ["run", "ensure:electron"], sourceRoot);
    }

    console.log("构建 dsh-pet……");
    await run(manager, ["run", "build"], sourceRoot);
    await ensureWindowsIcon();
    console.log("打包 Electron 桌面应用……");
    await run(manager, ["run", "dist"], sourceRoot);

    if (!isValidApp(distApp)) {
      throw new Error(`桌宠打包产物不完整：${distApp}`);
    }

    await writeFile(
      distMarker,
      `${JSON.stringify({ version }, null, 2)}\n`,
      "utf8",
    );
  }

  // 本版本号没变时也可能重新打包（比如刚打补丁），随包资源必须跟着刷新。
  await stage(rebuilt);
}

/** 把构建产物复制到随包资源暂存目录。 */
async function stage(force = false) {
  if (!isValidApp(distApp)) {
    throw new Error(`桌宠尚未打包：${distApp}。请先运行 pnpm pet:build。`);
  }
  const version = (await readMarker(distMarker)) ?? (await readSourceVersion());
  const stagedVersion = await readMarker(stageMarker);
  if (!force && stagedVersion === version && isValidApp(stageApp)) {
    console.log(`随包桌宠已是 ${version}，跳过复制。`);
    return;
  }

  await rm(stageApp, { recursive: true, force: true });
  await rm(stageMarker, { force: true });
  await mkdir(stageRoot, { recursive: true });
  await cp(distApp, stageApp, { recursive: true });
  await writeFile(stageMarker, `${JSON.stringify({ version }, null, 2)}\n`, "utf8");
  console.log(`已准备随包桌宠：${stageApp}（${version}）`);
}

/** 校验随包桌宠是否与源码版本一致。 */
async function check(required) {
  const sourceVersion = await readSourceVersion();
  const stagedVersion = await readMarker(stageMarker);
  if (!isValidApp(stageApp) || !stagedVersion) {
    const message = "桌宠尚未打包；请先在仓库根目录执行 pnpm pet:build。";
    if (required) throw new Error(message);
    console.log(message);
    process.exitCode = 1;
    return;
  }
  if (stagedVersion !== sourceVersion) {
    const message = `随包桌宠版本 ${stagedVersion} 与源码 ${sourceVersion} 不一致；请重新执行 pnpm pet:build。`;
    if (required) throw new Error(message);
    console.log(message);
    process.exitCode = 1;
    return;
  }
  console.log(`桌宠版本一致：${sourceVersion}`);
}

const command = process.argv[2] ?? "build";
if (command === "build") {
  await build(process.argv.includes("--force"));
} else if (command === "stage") {
  await stage();
} else if (command === "check") {
  await check(process.argv.includes("--require"));
} else {
  throw new Error(`未知 pet 命令：${command}`);
}
