// Kotana 便携包完整性清单。
//
// 清单本身不纳入 files：它描述的是打包完成后应保持不变的文件；data/
// 是运行时数据目录，不能因为日志、控制文件或用户设置变化而导致包校验失败。
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

export const PORTABLE_MANIFEST_FILE = "portable-manifest.json";
export const PORTABLE_MANIFEST_SCHEMA_VERSION = 1;
export const PORTABLE_PRODUCT = "kotana";
export const PORTABLE_PLATFORM = "win32-x64";

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u;
const MAX_FILES = 100_000;
const MAX_PATH_LENGTH = 4_096;

/** 运行时由 WebView2/Chromium 或输入法 DLL 动态追加的固定日志文件白名单。 */
const IGNORED_RUNTIME_LOG_FILES = new Set([
  "debug.log",
  "web-console/debug.log",
  "pet/debug.log",
]);

function isIgnoredRuntimeLog(relativePath) {
  return IGNORED_RUNTIME_LOG_FILES.has(relativePath.toLowerCase());
}

/** 便携包清单错误，code 是稳定的机器可识别分类。 */
export class PortableManifestError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = "PortableManifestError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new PortableManifestError(code, message);
}

function assertVersion(version) {
  if (typeof version !== "string" || !VERSION_PATTERN.test(version)) {
    fail("INVALID_VERSION", `版本不是有效的 x.y.z 格式：${String(version)}`);
  }
}

function assertRoot(root) {
  const resolvedRoot = resolve(root);
  if (!statSync(resolvedRoot, { throwIfNoEntry: false })?.isDirectory()) {
    fail("ROOT_NOT_FOUND", `便携包根目录不存在：${resolvedRoot}`);
  }
  return resolvedRoot;
}

/** 校验一个 manifest 中的相对 POSIX 路径，并返回安全的本地路径。 */
function resolveManifestPath(root, manifestPath) {
  if (
    typeof manifestPath !== "string" ||
    manifestPath.length === 0 ||
    manifestPath.length > MAX_PATH_LENGTH ||
    manifestPath.includes("\\") ||
    manifestPath.includes(":") ||
    manifestPath.startsWith("/")
  ) {
    fail(
      "INVALID_PATH",
      `清单路径不是安全的相对 POSIX 路径：${String(manifestPath)}`,
    );
  }

  const segments = manifestPath.split("/");
  if (
    segments.some(
      (segment) => segment.length === 0 || segment === "." || segment === "..",
    )
  ) {
    fail("INVALID_PATH", `清单路径包含空段或路径逃逸：${manifestPath}`);
  }

  if (manifestPath === PORTABLE_MANIFEST_FILE) {
    fail("INVALID_PATH", "清单不能把自己列入 files");
  }
  if (isIgnoredRuntimeLog(manifestPath)) {
    fail("INVALID_PATH", `运行时动态日志文件不能列入 files：${manifestPath}`);
  }

  const candidate = resolve(root, ...segments);
  const metadata = lstatSync(candidate, { throwIfNoEntry: false });
  if (!metadata) {
    fail("FILE_MISSING", `清单列出的文件不存在：${manifestPath}`);
  }

  // 先做词法边界检查，再逐级拒绝符号链接。这里不调用 root 的 realpath：
  // 受限 Windows 环境可能禁止读取用户目录的父级 junction；逐级 lstat 已
  // 足以防止清单路径借助重解析点逃逸。
  const escaped = relative(root, candidate);
  if (
    escaped === ".." ||
    escaped.startsWith(`..${sep}`) ||
    escaped.startsWith("../") ||
    /^[A-Za-z]:/u.test(escaped)
  ) {
    fail(
      "UNSAFE_TARGET",
      `清单路径解析后指向便携包根目录之外：${manifestPath}`,
    );
  }

  // 逐级拒绝符号链接，避免同一份清单在不同机器上解析到不同内容。
  let current = root;
  for (const segment of segments) {
    current = join(current, segment);
    if (lstatSync(current).isSymbolicLink()) {
      fail("SYMLINK_NOT_ALLOWED", `清单路径不能经过符号链接：${manifestPath}`);
    }
  }

  return candidate;
}

function hashFile(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function validateMetadata(root, manifest, expected) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    fail("INVALID_MANIFEST", "清单根节点必须是对象");
  }
  if (manifest.schemaVersion !== PORTABLE_MANIFEST_SCHEMA_VERSION) {
    fail(
      manifest.schemaVersion > PORTABLE_MANIFEST_SCHEMA_VERSION
        ? "UNSUPPORTED_SCHEMA"
        : "INVALID_SCHEMA",
      `不支持的 schemaVersion：${String(manifest.schemaVersion)}`,
    );
  }
  if (manifest.product !== (expected.product ?? PORTABLE_PRODUCT)) {
    fail(
      "INVALID_PRODUCT",
      `product 必须是 ${expected.product ?? PORTABLE_PRODUCT}`,
    );
  }
  if (manifest.platform !== (expected.platform ?? PORTABLE_PLATFORM)) {
    fail(
      "INVALID_PLATFORM",
      `platform 必须是 ${expected.platform ?? PORTABLE_PLATFORM}`,
    );
  }
  assertVersion(manifest.version);
  const versionSource = join(root, "app", "package.json");
  let appPackage;
  try {
    appPackage = JSON.parse(readFileSync(versionSource, "utf8"));
  } catch (error) {
    fail(
      error?.code === "ENOENT"
        ? "VERSION_SOURCE_MISSING"
        : "VERSION_SOURCE_INVALID",
      `无法读取 app/package.json 版本来源：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (appPackage?.version !== manifest.version) {
    fail(
      "VERSION_MISMATCH",
      `清单版本 ${manifest.version} 与 app/package.json 版本 ${String(appPackage?.version)} 不一致`,
    );
  }
  if (expected.version !== undefined && manifest.version !== expected.version) {
    fail(
      "VERSION_MISMATCH",
      `清单版本 ${manifest.version} 与期望版本 ${expected.version} 不一致`,
    );
  }
  if (
    typeof manifest.createdAt !== "string" ||
    manifest.createdAt.trim() === ""
  ) {
    fail("INVALID_MANIFEST", "createdAt 必须是非空字符串");
  }
  if (
    !Array.isArray(manifest.files) ||
    manifest.files.length === 0 ||
    manifest.files.length > MAX_FILES
  ) {
    fail("INVALID_MANIFEST", `files 必须包含 1-${MAX_FILES} 个文件`);
  }
}

/** 递归收集固定内容文件；data/ 和旧清单不进入清单。 */
function collectFiles(root, current = root, result = []) {
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const fullPath = join(current, entry.name);
    const relativePath = relative(root, fullPath).split(sep).join("/");

    if (current === root && entry.name === "data") {
      if (entry.isSymbolicLink() || !entry.isDirectory()) {
        fail(
          "MUTABLE_ROOT_INVALID",
          "便携包的 data 必须是普通目录，不能是符号链接或文件",
        );
      }
      continue;
    }
    // 根目录隐藏文件/目录也纳入清单校验，防止未列出的隐藏文件或残留目录逃过门禁。
    if (relativePath === PORTABLE_MANIFEST_FILE) {
      continue;
    }
    if (entry.isSymbolicLink()) {
      fail("SYMLINK_NOT_ALLOWED", `便携包不能包含符号链接：${relativePath}`);
    }
    if (entry.isDirectory()) {
      collectFiles(root, fullPath, result);
    } else if (entry.isFile()) {
      if (isIgnoredRuntimeLog(relativePath)) {
        continue;
      }
      result.push({
        path: relativePath,
        size: statSync(fullPath).size,
        sha256: hashFile(fullPath),
      });
    } else {
      fail(
        "UNSUPPORTED_ENTRY",
        `便携包包含无法纳入清单的文件系统条目：${relativePath}`,
      );
    }
  }
  return result;
}

/** 只收集固定目录中的文件路径，用于拒绝未被清单覆盖的新文件。 */
function collectFilePaths(root, current = root, result = []) {
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const fullPath = join(current, entry.name);
    const relativePath = relative(root, fullPath).split(sep).join("/");

    if (current === root && entry.name === "data") {
      if (entry.isSymbolicLink() || !entry.isDirectory()) {
        fail(
          "MUTABLE_ROOT_INVALID",
          "便携包的 data 必须是普通目录，不能是符号链接或文件",
        );
      }
      continue;
    }
    // 根目录隐藏文件/目录也纳入清单校验，防止未列出的隐藏文件或残留目录逃过门禁。
    if (relativePath === PORTABLE_MANIFEST_FILE) {
      continue;
    }
    if (entry.isSymbolicLink()) {
      fail("SYMLINK_NOT_ALLOWED", `便携包不能包含符号链接：${relativePath}`);
    }
    if (entry.isDirectory()) {
      collectFilePaths(root, fullPath, result);
    } else if (entry.isFile()) {
      if (isIgnoredRuntimeLog(relativePath)) {
        continue;
      }
      result.push(relativePath);
    } else {
      fail(
        "UNSUPPORTED_ENTRY",
        `便携包包含无法纳入清单的文件系统条目：${relativePath}`,
      );
    }
  }
  return result;
}

/** 创建内存中的便携包清单。 */
export function createPortableManifest(root, metadata) {
  const resolvedRoot = assertRoot(root);
  const product = metadata?.product ?? PORTABLE_PRODUCT;
  const platform = metadata?.platform ?? PORTABLE_PLATFORM;
  const version = metadata?.version;
  assertVersion(version);

  const files = collectFiles(resolvedRoot).sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
  if (files.length === 0) {
    fail("EMPTY_PACKAGE", "便携包没有可纳入清单的固定文件");
  }

  return {
    schemaVersion: PORTABLE_MANIFEST_SCHEMA_VERSION,
    product,
    version,
    platform,
    createdAt: metadata?.createdAt ?? new Date().toISOString(),
    files,
  };
}

/** 原子写入清单，避免进程中断留下半个 JSON。 */
export function writePortableManifest(root, manifest) {
  const resolvedRoot = assertRoot(root);
  const target = join(resolvedRoot, PORTABLE_MANIFEST_FILE);
  const temporary = `${target}.tmp-${process.pid}-${Date.now()}`;
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(temporary, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  renameSync(temporary, target);
  return target;
}

/** 创建并原子写入清单。 */
export function createAndWritePortableManifest(root, metadata) {
  const manifest = createPortableManifest(root, metadata);
  const path = writePortableManifest(root, manifest);
  return { path, manifest };
}

/** 校验清单及其列出的每个文件。 */
export function validatePortableManifest(root, manifest, expected = {}) {
  const resolvedRoot = assertRoot(root);
  validateMetadata(resolvedRoot, manifest, expected);

  const seen = new Set();
  const seenLower = new Set();
  let previousPath = "";
  for (const file of manifest.files) {
    if (!file || typeof file !== "object" || Array.isArray(file)) {
      fail("INVALID_MANIFEST", "files 中的条目必须是对象");
    }
    const filePath = file.path;
    if (typeof filePath !== "string") {
      fail("INVALID_PATH", `清单文件路径必须是字符串：${String(filePath)}`);
    }
    const lowerPath = filePath.toLowerCase();
    if (seen.has(filePath) || seenLower.has(lowerPath)) {
      fail("DUPLICATE_FILE", `files 中存在重复路径：${filePath}`);
    }
    if (previousPath !== "" && previousPath >= filePath) {
      fail("UNSORTED_FILES", "清单 files 必须按 path 使用确定性升序排列");
    }
    previousPath = filePath;
    seen.add(filePath);
    seenLower.add(lowerPath);
    const target = resolveManifestPath(resolvedRoot, filePath);
    if (!Number.isSafeInteger(file.size) || file.size < 0) {
      fail("INVALID_MANIFEST", `文件大小不是非负安全整数：${filePath}`);
    }
    if (typeof file.sha256 !== "string" || !SHA256_PATTERN.test(file.sha256)) {
      fail("INVALID_HASH", `文件 sha256 不是小写 64 位十六进制：${filePath}`);
    }
    if (!lstatSync(target, { throwIfNoEntry: false })?.isFile()) {
      fail("FILE_MISSING", `清单列出的文件不存在：${filePath}`);
    }
    const actualSize = statSync(target).size;
    if (actualSize !== file.size) {
      fail(
        "FILE_SIZE_MISMATCH",
        `${filePath} 的大小为 ${actualSize}，清单为 ${file.size}`,
      );
    }
    const actualHash = hashFile(target);
    if (actualHash !== file.sha256) {
      fail(
        "FILE_HASH_MISMATCH",
        `${filePath} 的 sha256 为 ${actualHash}，清单为 ${file.sha256}`,
      );
    }
  }

  const listed = new Set(manifest.files.map((file) => file.path));
  for (const actualPath of collectFilePaths(resolvedRoot).sort()) {
    if (!listed.has(actualPath)) {
      fail("UNLISTED_FILE", `便携包存在未列入清单的固定文件：${actualPath}`);
    }
  }

  return manifest;
}

/** 读取并校验便携包清单。 */
export function readAndValidatePortableManifest(root, expected = {}) {
  const resolvedRoot = assertRoot(root);
  const path = join(resolvedRoot, PORTABLE_MANIFEST_FILE);
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") {
      fail("MANIFEST_NOT_FOUND", `找不到便携包清单：${path}`);
    }
    fail(
      "MANIFEST_INVALID_JSON",
      `无法解析便携包清单：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return validatePortableManifest(resolvedRoot, parsed, expected);
}
