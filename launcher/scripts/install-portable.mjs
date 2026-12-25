// Kotana 便携包安装器基础能力。
//
// 本模块只负责把一个已经通过 portable-manifest 校验的便携包安装到全新的
// 目标目录，并可选地从旧安装复制 data/。不覆盖已有安装目录，也不实现自动
// 更新、签名、旧版本替换或失败回滚；这样当前安装动作具备可验证的原子落地边界。
import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { pathToFileURL } from "node:url";
import {
  PortableManifestError,
  readAndValidatePortableManifest,
} from "./portable-manifest.mjs";

/** 安装动作错误，code 是稳定的机器可识别分类。 */
export class PortableInstallError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = "PortableInstallError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new PortableInstallError(code, message);
}

function asResolvedPath(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    fail("INVALID_ARGUMENT", `${label} 不能为空`);
  }
  return resolve(value);
}

function lstatIfExists(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    fail(
      "PATH_ACCESS_FAILED",
      `无法访问路径 ${path}：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** 判断 child 是否等于 parent 或位于 parent 下。 */
function isSameOrDescendant(parent, child) {
  const parentPath = resolve(parent);
  const childPath = resolve(child);
  const relation = relative(parentPath, childPath);
  if (relation === "") return true;
  if (
    relation === ".." ||
    relation.startsWith(`..${sep}`) ||
    isAbsolute(relation)
  ) {
    return false;
  }
  return true;
}

function assertPairDoesNotOverlap(left, right, leftLabel, rightLabel) {
  if (isSameOrDescendant(left, right) || isSameOrDescendant(right, left)) {
    fail(
      "PATH_OVERLAP",
      `${leftLabel} 与 ${rightLabel} 不能互相包含：${left}，${right}`,
    );
  }
}

function assertNoPathOverlap(source, target, dataFrom) {
  assertPairDoesNotOverlap(source, target, "source", "target");
  if (dataFrom) {
    assertPairDoesNotOverlap(dataFrom, target, "dataFrom", "target");
    assertPairDoesNotOverlap(source, dataFrom, "source", "dataFrom");
  }
}

/**
 * 检查一条路径上所有已经存在的父级，拒绝符号链接和 Windows junction。
 *
 * Node 在 Windows 上把 junction 暴露为 isSymbolicLink()；对未被 Node 标成
 * 链接的 reparse point，后续 realpath containment 与目录访问集合仍会阻止
 * 路径逃逸和递归循环。目标路径允许末端不存在，但它的已有父级不能是 reparse。
 */
function assertNoReparsePointsInPath(path, label) {
  let current = resolve(path);
  while (true) {
    const metadata = lstatIfExists(current);
    if (metadata?.isSymbolicLink()) {
      fail(
        "REPARSE_POINT_NOT_ALLOWED",
        `${label}不能经过符号链接或 Windows reparse point：${current}`,
      );
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

function assertDirectory(path, code, label) {
  const metadata = lstatIfExists(path);
  if (!metadata) {
    fail(code, `${label}不存在：${path}`);
  }
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    fail(code, `${label}必须是普通目录：${path}`);
  }
}

function resolveExistingDirectory(path, code, label) {
  assertNoReparsePointsInPath(path, label);
  assertDirectory(path, code, label);
  try {
    return realpathSync.native(path);
  } catch (error) {
    fail(
      code === "SOURCE_NOT_FOUND"
        ? "SOURCE_ACCESS_FAILED"
        : "DATA_SOURCE_ACCESS_FAILED",
      `无法解析${label} ${path}：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function assertTargetUnavailable(target) {
  // lstat 而不是 existsSync：即使是指向不存在位置的 dangling link，也不能覆盖。
  if (lstatIfExists(target)) {
    fail(
      "TARGET_EXISTS",
      `目标目录已存在；本模块不会覆盖已有安装，请选择新的目标目录：${target}`,
    );
  }

  const parent = dirname(target);
  assertNoReparsePointsInPath(parent, "目标父目录");
  try {
    mkdirSync(parent, { recursive: true });
  } catch (error) {
    fail(
      "TARGET_PARENT_CREATE_FAILED",
      `无法创建目标父目录 ${parent}：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  assertNoReparsePointsInPath(parent, "目标父目录");
  assertDirectory(parent, "TARGET_PARENT_INVALID", "目标父目录");

  // 父目录创建期间如果有人抢先创建 target，不能继续安装或覆盖它。
  if (lstatIfExists(target)) {
    fail(
      "TARGET_EXISTS",
      `目标目录已存在；本模块不会覆盖已有安装，请选择新的目标目录：${target}`,
    );
  }

  try {
    return resolve(realpathSync.native(parent), basename(target));
  } catch (error) {
    fail(
      "TARGET_PARENT_INVALID",
      `无法解析目标父目录 ${parent}：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function assertCanonicalPathOverlap(sourceReal, targetReal, dataFromReal) {
  assertPairDoesNotOverlap(sourceReal, targetReal, "source", "target");
  if (dataFromReal) {
    assertPairDoesNotOverlap(dataFromReal, targetReal, "dataFrom", "target");
    assertPairDoesNotOverlap(sourceReal, dataFromReal, "source", "dataFrom");
  }
}

function pathComparisonKey(path) {
  const resolved = resolve(path);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** 检查迁移数据中的真实路径仍在 dataFrom 内，防止 junction/链接逃逸。 */
function assertContainedRealPath(rootLexical, rootReal, candidate, label) {
  let real;
  try {
    real = realpathSync.native(candidate);
  } catch (error) {
    fail(
      "DATA_SOURCE_ACCESS_FAILED",
      `无法解析${label} ${candidate}：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isSameOrDescendant(rootReal, real)) {
    fail(
      "DATA_SOURCE_PATH_ESCAPE",
      `${label}解析后逃逸出 dataFrom：${candidate}`,
    );
  }

  // 即使某种 reparse point 没有被 Node 标成 symbolic link，真实相对路径
  // 与词法相对路径不一致时也拒绝，避免别名目录造成递归或重复复制。
  const lexicalRelation = pathComparisonKey(relative(rootLexical, candidate));
  const realRelation = pathComparisonKey(relative(rootReal, real));
  if (lexicalRelation !== realRelation) {
    fail(
      "DATA_SOURCE_LINK_NOT_ALLOWED",
      `${label}包含未被允许的 reparse point：${candidate}`,
    );
  }
  return real;
}

function copyFile(source, target) {
  try {
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
  } catch (error) {
    fail(
      "COPY_FAILED",
      `复制文件失败：${source} -> ${target}：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * 复制 data/ 时同时拒绝链接、路径逃逸和真实目录循环。
 * visitedRealDirectories 是 reparse point 未被 lstat 标成链接时的最后一道循环保护。
 */
function copyDataTree(sourceRoot, targetRoot, current = sourceRoot, state) {
  const context = state ?? {
    rootReal: resolveExistingDirectory(
      sourceRoot,
      "DATA_SOURCE_NOT_FOUND",
      "dataFrom/data",
    ),
    visitedRealDirectories: new Set(),
  };
  const realCurrent = assertContainedRealPath(
    sourceRoot,
    context.rootReal,
    current,
    "迁移路径",
  );
  if (context.visitedRealDirectories.has(realCurrent)) {
    fail(
      "DATA_SOURCE_CYCLE",
      `迁移数据包含循环目录或重复解析到同一目录：${current}`,
    );
  }
  context.visitedRealDirectories.add(realCurrent);

  let entries;
  try {
    entries = readdirSync(current, { withFileTypes: true });
  } catch (error) {
    fail(
      "DATA_SOURCE_ACCESS_FAILED",
      `无法读取迁移数据目录 ${current}：${error instanceof Error ? error.message : String(error)}`,
    );
  }

  for (const entry of entries) {
    const source = join(current, entry.name);
    const target = join(targetRoot, relative(sourceRoot, source));
    const metadata = lstatIfExists(source);
    if (!metadata) {
      fail("DATA_SOURCE_ACCESS_FAILED", `迁移路径在复制时消失：${source}`);
    }
    if (metadata.isSymbolicLink()) {
      fail(
        "DATA_SOURCE_LINK_NOT_ALLOWED",
        `迁移数据不能包含符号链接或 Windows reparse point：${source}`,
      );
    }
    assertContainedRealPath(sourceRoot, context.rootReal, source, "迁移路径");

    if (metadata.isDirectory()) {
      try {
        mkdirSync(target, { recursive: true });
      } catch (error) {
        fail(
          "COPY_FAILED",
          `创建迁移目录失败：${target}：${error instanceof Error ? error.message : String(error)}`,
        );
      }
      copyDataTree(sourceRoot, targetRoot, source, context);
    } else if (metadata.isFile()) {
      copyFile(source, target);
    } else {
      fail(
        "DATA_SOURCE_ENTRY_UNSUPPORTED",
        `迁移数据包含不支持的文件类型：${source}`,
      );
    }
  }
}

function assertRegularFile(path, code, label) {
  const metadata = lstatIfExists(path);
  if (!metadata || !metadata.isFile() || metadata.isSymbolicLink()) {
    fail(code, `${label}必须是普通文件：${path}`);
  }
}

function assertSourceFileSafe(
  sourceRootReal,
  path,
  label,
  code = "SOURCE_MANIFEST_INVALID",
) {
  assertNoReparsePointsInPath(path, label);
  assertRegularFile(path, code, label);
  let real;
  try {
    real = realpathSync.native(path);
  } catch (error) {
    fail(
      code,
      `无法解析${label}：${path}：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isSameOrDescendant(sourceRootReal, real)) {
    fail(code, `${label}解析后逃逸出 source：${path}`);
  }
}

function copyManifestFiles(source, sourceReal, target, manifest) {
  // manifest 本身不在 files 中，但暂存目录必须携带它才能重新校验。
  const manifestSource = join(source, "portable-manifest.json");
  assertSourceFileSafe(sourceReal, manifestSource, "portable-manifest.json");
  copyFile(manifestSource, join(target, "portable-manifest.json"));
  for (const file of manifest.files) {
    const sourcePath = join(source, ...file.path.split("/"));
    const targetPath = join(target, ...file.path.split("/"));
    assertSourceFileSafe(
      sourceReal,
      sourcePath,
      `source 固定文件 ${file.path}`,
      "COPY_FAILED",
    );
    copyFile(sourcePath, targetPath);
  }
}

function createStagingPath(target) {
  const suffix = `${process.pid}-${Date.now()}-${randomBytes(6).toString("hex")}`;
  return `${target}.kotana-installing-${suffix}`;
}

function assertStagingPath(staging, target) {
  if (staging === target || dirname(staging) !== dirname(target)) {
    fail("STAGING_INVALID", `staging 必须与 target 位于同一父目录：${staging}`);
  }
  if (lstatIfExists(staging)) {
    // 调用方可能是并发安装或残留目录；mkdir 失败后不会清理这个非本次创建的目录。
    return;
  }
  assertNoReparsePointsInPath(dirname(staging), "staging 父目录");
}

function captureStagingIdentity(path) {
  const metadata = lstatIfExists(path);
  if (!metadata || !metadata.isDirectory() || metadata.isSymbolicLink()) {
    fail("STAGING_CREATE_FAILED", `staging 创建后不是普通目录：${path}`);
  }
  return { dev: metadata.dev, ino: metadata.ino, mode: metadata.mode };
}

function isSameStagingIdentity(left, right) {
  return (
    left.dev === right.dev && left.ino === right.ino && left.mode === right.mode
  );
}

function cleanupStaging(path, identity, originalError) {
  const metadata = lstatIfExists(path);
  if (!metadata) return;
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new PortableInstallError(
      "STAGING_CLEANUP_SKIPPED",
      `为避免误删非本次创建的路径，未清理 staging：${path}`,
    );
  }
  const currentIdentity = {
    dev: metadata.dev,
    ino: metadata.ino,
    mode: metadata.mode,
  };
  if (!isSameStagingIdentity(identity, currentIdentity)) {
    throw new PortableInstallError(
      "STAGING_CLEANUP_SKIPPED",
      `staging 身份已变化，为避免误删其它目录而跳过清理：${path}`,
    );
  }
  try {
    rmSync(path, { recursive: true, force: true });
  } catch (error) {
    throw new PortableInstallError(
      "STAGING_CLEANUP_FAILED",
      `安装失败且 staging 清理失败：${path}；原始错误：${originalError instanceof Error ? originalError.message : String(originalError)}；清理错误：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * 安装便携包到全新的目标目录。
 *
 * @param {{source: string, target: string, dataFrom?: string}} input
 * @param {{createStagingPath?: (target: string) => string, beforeCopy?: () => void, beforeDataMigration?: () => void, beforeStagingVerify?: () => void, rename?: (from: string, to: string) => void}} [hooks] 仅供单元测试注入失败点，命令行不暴露。
 * @returns {{source: string, target: string, version: string, dataMigrated: boolean}}
 */
export function installPortablePackage(input, hooks = {}) {
  const source = asResolvedPath(input?.source, "source");
  const target = asResolvedPath(input?.target, "target");
  const dataFrom = input?.dataFrom
    ? asResolvedPath(input.dataFrom, "dataFrom")
    : undefined;

  // 先做词法检查，哪怕某个输入不存在，也不允许三个路径互相包含。
  // 这样错误不会因为先访问 dataFrom 而绕过路径安全门禁。
  assertNoPathOverlap(source, target, dataFrom);
  assertNoReparsePointsInPath(source, "source");
  const sourceReal = resolveExistingDirectory(
    source,
    "SOURCE_NOT_FOUND",
    "source",
  );
  let dataFromReal;
  if (dataFrom) {
    assertNoReparsePointsInPath(dataFrom, "dataFrom");
    dataFromReal = resolveExistingDirectory(
      dataFrom,
      "DATA_SOURCE_NOT_FOUND",
      "dataFrom",
    );
  }
  if (dataFromReal)
    assertCanonicalPathOverlap(sourceReal, dataFromReal, undefined);

  assertSourceFileSafe(
    sourceReal,
    join(source, "portable-manifest.json"),
    "portable-manifest.json",
  );
  let manifest;
  try {
    manifest = readAndValidatePortableManifest(source);
  } catch (error) {
    if (error instanceof PortableManifestError) {
      fail(
        "SOURCE_MANIFEST_INVALID",
        `source 不是可安装的有效便携包：${error.message}`,
      );
    }
    throw error;
  }

  const targetReal = assertTargetUnavailable(target);
  assertCanonicalPathOverlap(sourceReal, targetReal, dataFromReal);

  const stagingFactory =
    typeof hooks.createStagingPath === "function"
      ? hooks.createStagingPath
      : createStagingPath;
  const staging = asResolvedPath(stagingFactory(target), "staging");
  assertStagingPath(staging, target);
  let stagingCreated = false;
  let stagingIdentity;
  try {
    try {
      mkdirSync(staging, { recursive: false });
      stagingCreated = true;
      stagingIdentity = captureStagingIdentity(staging);
    } catch (error) {
      fail(
        "STAGING_CREATE_FAILED",
        `无法创建安装暂存目录 ${staging}：${error instanceof Error ? error.message : String(error)}`,
      );
    }

    try {
      hooks.beforeCopy?.();
      copyManifestFiles(source, sourceReal, staging, manifest);
    } catch (error) {
      if (error instanceof PortableInstallError) throw error;
      fail(
        "COPY_FAILED",
        `复制便携包文件失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }

    try {
      mkdirSync(join(staging, "data"), { recursive: true });
    } catch (error) {
      fail(
        "COPY_FAILED",
        `创建 staging/data 失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (dataFrom) {
      const oldData = join(dataFrom, "data");
      assertDirectory(oldData, "DATA_SOURCE_NOT_FOUND", "dataFrom/data");
      assertNoReparsePointsInPath(oldData, "dataFrom/data");
      try {
        hooks.beforeDataMigration?.();
        copyDataTree(oldData, join(staging, "data"));
      } catch (error) {
        if (error instanceof PortableInstallError) throw error;
        fail(
          "DATA_SOURCE_ACCESS_FAILED",
          `迁移旧 data 失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    // 复制完成后重新校验，确保落地目录满足启动器 production 门禁。
    try {
      hooks.beforeStagingVerify?.();
      readAndValidatePortableManifest(staging, { version: manifest.version });
    } catch (error) {
      if (error instanceof PortableManifestError) {
        fail("STAGING_VERIFY_FAILED", `安装暂存目录校验失败：${error.message}`);
      }
      if (error instanceof PortableInstallError) throw error;
      fail(
        "STAGING_VERIFY_FAILED",
        `安装暂存目录校验失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }

    // 在最终提交前再次检查，避免检查后有人抢先创建 target；已有目录绝不覆盖。
    assertTargetUnavailable(target);
    try {
      const renameOperation =
        typeof hooks.rename === "function" ? hooks.rename : renameSync;
      renameOperation(staging, target);
    } catch (error) {
      fail(
        "TARGET_COMMIT_FAILED",
        `安装目录原子落地失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }

    // rename 同一父目录是唯一提交点；manifest 已随 staging 一并原子落地。
    const committedManifest = lstatIfExists(
      join(target, "portable-manifest.json"),
    );
    if (!committedManifest?.isFile()) {
      fail(
        "TARGET_MANIFEST_MISSING",
        `安装完成后缺少 portable-manifest.json：${target}`,
      );
    }

    return {
      source,
      target,
      version: manifest.version,
      dataMigrated: Boolean(dataFrom),
    };
  } catch (error) {
    if (stagingCreated && stagingIdentity) {
      try {
        cleanupStaging(staging, stagingIdentity, error);
      } catch (cleanupError) {
        throw cleanupError;
      }
    }
    throw error;
  }
}

function parseArgs(argv) {
  const options = { source: undefined, target: undefined, dataFrom: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--source") {
      const value = argv[++index];
      if (!value || value.startsWith("--")) {
        fail("INVALID_ARGUMENT", "缺少 --source 的值");
      }
      options.source = value;
    } else if (argument === "--target") {
      const value = argv[++index];
      if (!value || value.startsWith("--")) {
        fail("INVALID_ARGUMENT", "缺少 --target 的值");
      }
      options.target = value;
    } else if (argument === "--data-from") {
      const value = argv[++index];
      if (!value || value.startsWith("--")) {
        fail("INVALID_ARGUMENT", "缺少 --data-from 的值");
      }
      options.dataFrom = value;
    } else if (argument === "--help" || argument === "-h") {
      console.log(
        `用法：node install-portable.mjs --source <便携包目录> --target <安装目录> [--data-from <旧安装目录>]`,
      );
      process.exit(0);
    } else if (!argument.startsWith("-") && options.target === undefined) {
      // 兼容 install-kotana.cmd <安装目录> [--data-from <旧安装目录>] 位置参数形式。
      options.target = argument;
    } else {
      fail("INVALID_ARGUMENT", `未知参数：${argument}`);
    }
  }
  if (!options.source || !options.target) {
    fail("INVALID_ARGUMENT", "必须提供 --source 和 --target");
  }
  return options;
}

function main() {
  try {
    const result = installPortablePackage(parseArgs(process.argv.slice(2)));
    console.log(`Kotana 安装完成：${result.target}`);
    console.log(`版本：${result.version}`);
    console.log(`数据迁移：${result.dataMigrated ? "是" : "否"}`);
  } catch (error) {
    console.error(
      `Kotana 安装失败：${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}

const invokedPath = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href
  : "";
if (import.meta.url === invokedPath) {
  main();
}
