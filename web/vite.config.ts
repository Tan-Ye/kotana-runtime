import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type PluginOption } from "vite";

/** 当前配置文件所在目录，作为 Vite 的 root。 */
const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * 尝试加载 @vitejs/plugin-react。
 *
 * 它只负责 React Fast Refresh（组件级热替换），不参与 JSX 编译：
 * JSX 由 Vite 内置的 esbuild 按 `react-jsx` 处理。
 * 大版本不匹配时（例如 plugin-react 6 需要 Vite 8，而项目用 Vite 7），
 * 导入会抛 ERR_PACKAGE_PATH_NOT_EXPORTED: './internal'。
 * 这里降级为整页刷新，而不是让 dev server 直接起不来。
 */
async function reactPlugin(): Promise<PluginOption[]> {
  try {
    const module = await import("@vitejs/plugin-react");
    return [module.default()];
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(
      `[kotana] @vitejs/plugin-react 加载失败，改为整页刷新（无 Fast Refresh）：${reason}`,
    );
    return [];
  }
}

/**
 * 前端构建配置。
 *
 * 页面只依赖浏览器可用的 SDK 模块（client / transport / 领域类型），
 * 不会把 Node Runtime 打进 WebView。
 */
export default defineConfig(async () => ({
  root: here,
  plugins: [...(await reactPlugin()), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(here, "src"),
    },
  },
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    outDir: path.resolve(here, "../web-dist"),
    emptyOutDir: true,
  },
  clearScreen: false,
}));
