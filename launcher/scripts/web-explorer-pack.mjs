// 便携包中暂存独立工具 tools/web-explorer 的零副作用辅助函数。
// 与 kotana-runtime 一致，调用方先通过 pnpm deploy --prod --node-linker=hoisted
// 产出独立生产依赖目录，再调用 stageWebExplorerTool 拷贝并校验零符号链接。
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { join, relative, resolve, sep } from "node:path";

/** 递归校验目标目录下不存在符号链接，并统计普通文件数。 */
function verifyNoSymlinksAndCount(rootDir, currentDir = rootDir) {
  let count = 0;

  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const fullPath = join(currentDir, entry.name);
    const meta = lstatSync(fullPath);

    if (meta.isSymbolicLink()) {
      const rel = relative(rootDir, fullPath).split(sep).join("/");
      throw new Error(`web-explorer 打包目录不允许包含符号链接：${rel}`);
    }

    if (meta.isDirectory()) {
      count += verifyNoSymlinksAndCount(rootDir, fullPath);
    } else if (meta.isFile()) {
      count += 1;
    }
  }

  return count;
}

/**
 * 将已部署生产依赖的 `web-explorer` 目录暂存至 `<outDir>/tools/web-explorer`。
 *
 * - 校验 `package.json`、`src/index.ts`、`node_modules` 均存在；
 * - 使用 `dereference: true` 复制并删除 `node_modules/.bin`，防止便携包清单校验因符号链接失败；
 * - 回扫确认最终目录零符号链接并返回 `{ targetDir, fileCount }`。
 */
export function stageWebExplorerTool({ deployDir, outDir }) {
  if (typeof deployDir !== "string" || !deployDir.trim()) {
    throw new Error("stageWebExplorerTool 需要有效的 deployDir 路径");
  }
  if (typeof outDir !== "string" || !outDir.trim()) {
    throw new Error("stageWebExplorerTool 需要有效的 outDir 路径");
  }

  const resolvedDeploy = resolve(deployDir);
  const resolvedOut = resolve(outDir);

  const pkgPath = join(resolvedDeploy, "package.json");
  const entryPath = join(resolvedDeploy, "src", "index.ts");
  const srcDir = join(resolvedDeploy, "src");
  const nodeModulesDir = join(resolvedDeploy, "node_modules");

  if (!existsSync(pkgPath)) {
    throw new Error(`web-explorer 部署目录缺少 package.json：${pkgPath}`);
  }
  if (!existsSync(entryPath)) {
    throw new Error(`web-explorer 部署目录缺少 src/index.ts：${entryPath}`);
  }
  if (!existsSync(nodeModulesDir)) {
    throw new Error(`web-explorer 部署目录缺少 node_modules：${nodeModulesDir}`);
  }

  const targetDir = join(resolvedOut, "tools", "web-explorer");
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });

  const sourceBinDir = join(nodeModulesDir, ".bin");
  copyFileSync(pkgPath, join(targetDir, "package.json"));
  cpSync(srcDir, join(targetDir, "src"), { recursive: true, dereference: true });
  cpSync(nodeModulesDir, join(targetDir, "node_modules"), {
    recursive: true,
    dereference: true,
    // 复制阶段即跳过顶层 .bin，防止悬空符号链接导致 dereference 提前抛 ENOENT。
    filter: (sourcePath) => {
      const resolvedSource = resolve(sourcePath);
      return (
        resolvedSource !== sourceBinDir &&
        !resolvedSource.startsWith(`${sourceBinDir}${sep}`)
      );
    },
  });

  // 兜底移除可能残留的顶层 .bin 目录。
  const binDir = join(targetDir, "node_modules", ".bin");
  if (existsSync(binDir)) {
    rmSync(binDir, { recursive: true, force: true });
  }

  const fileCount = verifyNoSymlinksAndCount(targetDir);
  return { targetDir, fileCount };
}
