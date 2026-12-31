// 便携包中暂存独立工具 tools/desktop-operator 的零副作用辅助函数。
// 正式环境目录：<outDir>/tools/desktop-operator/{package.json,src/,desktop-operator-helper.exe}
// 与 app/src/runtime/tool-paths.ts 的正式环境默认路径 1:1 对齐。
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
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
      throw new Error(`desktop-operator 打包目录不允许包含符号链接：${rel}`);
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
 * 将 `tools/desktop-operator`（零 npm 运行时依赖）与原生辅助 exe 暂存至便携包。
 *
 * - 校验 `package.json`、`src/index.ts` 与 `helperExe` 均存在；
 * - 仅复制 `package.json`、`src/` 与 `desktop-operator-helper.exe`，不带 `native/target/`、`node_modules/`、`test/`；
 * - 使用 `dereference: true` 拷贝并回扫确认零符号链接；
 * - 返回 `{ targetDir, fileCount, helperBytes }`。
 */
export function stageDesktopOperatorTool({ toolDir, helperExe, outDir }) {
  if (typeof toolDir !== "string" || !toolDir.trim()) {
    throw new Error("stageDesktopOperatorTool 需要有效的 toolDir 路径");
  }
  if (typeof helperExe !== "string" || !helperExe.trim()) {
    throw new Error("stageDesktopOperatorTool 需要有效的 helperExe 路径");
  }
  if (typeof outDir !== "string" || !outDir.trim()) {
    throw new Error("stageDesktopOperatorTool 需要有效的 outDir 路径");
  }

  const resolvedToolDir = resolve(toolDir);
  const resolvedHelperExe = resolve(helperExe);
  const resolvedOut = resolve(outDir);

  const pkgPath = join(resolvedToolDir, "package.json");
  const entryPath = join(resolvedToolDir, "src", "index.ts");
  const srcDir = join(resolvedToolDir, "src");

  if (!existsSync(pkgPath)) {
    throw new Error(`desktop-operator 目录缺少 package.json：${pkgPath}`);
  }
  if (!existsSync(entryPath)) {
    throw new Error(`desktop-operator 目录缺少 src/index.ts：${entryPath}`);
  }
  if (!statSync(srcDir).isDirectory()) {
    throw new Error(`desktop-operator src 路径不是目录：${srcDir}`);
  }
  if (!existsSync(resolvedHelperExe)) {
    throw new Error(
      `desktop-operator 缺少原生辅助程序：${resolvedHelperExe}`,
    );
  }
  if (!statSync(resolvedHelperExe).isFile()) {
    throw new Error(
      `desktop-operator 原生辅助程序路径不是普通文件：${resolvedHelperExe}`,
    );
  }

  const targetDir = join(resolvedOut, "tools", "desktop-operator");
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });

  copyFileSync(pkgPath, join(targetDir, "package.json"));
  cpSync(srcDir, join(targetDir, "src"), { recursive: true, dereference: true });
  const targetHelper = join(targetDir, "desktop-operator-helper.exe");
  copyFileSync(resolvedHelperExe, targetHelper);

  const fileCount = verifyNoSymlinksAndCount(targetDir);
  const helperBytes = statSync(targetHelper).size;
  return { targetDir, fileCount, helperBytes };
}
