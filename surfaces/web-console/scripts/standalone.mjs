import { execFile, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { createStandaloneMockResponder } from "../web/src/lib/standalone-mock.ts";

/**
 * 主界面独立运行与自检宿主脚本（零外部依赖，不依赖 `app/`）。
 *
 * 作用：
 * 1. 保持生产二进制严格遵守 `docs/TOOLS_API.md`（无 `--data-dir` 直接报错退出）；
 * 2. 独立启动真实 Tauri 桌面窗口时，自动准备隔离的临时数据目录、本机启动器 HTTP 桩
 *    （`<dataDir>/launcher/control.json`）以及 stdio JSONL `hello` 握手与请求响应；
 * 3. 若当前终端具备 Rust/MSVC 环境，在 `dist-web` 更新后自动增量重编桌面壳；
 *    若当前终端未配置 MSVC `link.exe` 但存在已编译的 `debug` 桌面壳，则自动拉起
 *    本地 `127.0.0.1:1420` Vite 服务并回退复用已有桌面壳，确保最新前端界面依然可用；
 * 4. 支持 `--smoke` 非交互自检模式。
 */
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseCliArgs(argv) {
  let dataDir = null;
  let exePath = null;
  let smoke = false;
  let noRebuild = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--smoke") {
      smoke = true;
    } else if (arg === "--no-rebuild") {
      noRebuild = true;
    } else if (arg === "--data-dir") {
      const val = argv[i + 1];
      if (!val || !isAbsolute(val)) {
        throw new Error("--data-dir 必须提供绝对路径");
      }
      dataDir = resolve(val);
      i += 1;
    } else if (arg === "--exe") {
      const val = argv[i + 1];
      if (!val) throw new Error("--exe 需要提供可执行文件路径");
      exePath = resolve(val);
      i += 1;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }

  return { dataDir, exePath, smoke, noRebuild };
}

function resolveBinaryAndFreshness(explicitExe, noRebuild) {
  if (explicitExe) {
    if (!existsSync(explicitExe)) {
      throw new Error(`指定的主界面可执行文件不存在：${explicitExe}`);
    }
    return { exe: explicitExe, needsDevServer: false };
  }

  const distIndex = resolve(projectRoot, "dist-web", "index.html");
  const viteBin = resolve(projectRoot, "node_modules", "vite", "bin", "vite.js");

  if (!existsSync(distIndex)) {
    console.error("[standalone] dist-web 尚未构建，正在执行前端构建…");
    const webRes = spawnSync(
      process.execPath,
      [viteBin, "build", "--config", "web/vite.config.ts"],
      { cwd: projectRoot, stdio: "inherit" },
    );
    if (webRes.status !== 0) {
      throw new Error("前端 dist-web 构建失败");
    }
  }

  const binName =
    process.platform === "win32"
      ? "kotana-web-console.exe"
      : "kotana-web-console";
  const debugExe = resolve(projectRoot, "src-tauri", "target", "debug", binName);
  const releaseExe = resolve(
    projectRoot,
    "src-tauri",
    "target",
    "release",
    binName,
  );

  let chosen = existsSync(debugExe)
    ? debugExe
    : existsSync(releaseExe)
      ? releaseExe
      : null;

  const distMtime = statSync(distIndex).mtimeMs;
  const exeStale =
    chosen === null || (!noRebuild && statSync(chosen).mtimeMs < distMtime);

  if (exeStale && !noRebuild) {
    console.error("[standalone] 检测到前端产物更新，尝试增量编译 Tauri 桌面壳…");
    const cargoRes = spawnSync(
      "cargo",
      ["build", "--manifest-path", "src-tauri/Cargo.toml"],
      { cwd: projectRoot, encoding: "utf8" },
    );
    if (cargoRes.status === 0 && existsSync(debugExe)) {
      return { exe: debugExe, needsDevServer: false };
    }

    if (chosen === null) {
      const detail = String(cargoRes.stderr ?? cargoRes.stdout ?? "").trim();
      throw new Error(
        `未找到已编译的主界面可执行文件，且 cargo build 失败（请确认已安装 Rust 与 MSVC Build Tools）：\n${detail}`,
      );
    }

    console.error(
      "[standalone] 当前终端未完成 cargo 增量重编（例如未加载 MSVC link.exe），将复用已有桌面壳并按需挂载本地 Vite 前端。",
    );
    return {
      exe: chosen,
      needsDevServer: chosen === debugExe,
    };
  }

  if (!chosen || !existsSync(chosen)) {
    throw new Error("未能找到编译后的 kotana-web-console 可执行文件");
  }

  return {
    exe: chosen,
    needsDevServer: chosen === debugExe && statSync(chosen).mtimeMs < distMtime,
  };
}

function isPortListening(port, host = "127.0.0.1") {
  return new Promise((res) => {
    const socket = net.connect({ port, host });
    socket.once("connect", () => {
      socket.destroy();
      res(true);
    });
    socket.once("error", () => {
      socket.destroy();
      res(false);
    });
  });
}

async function ensureViteDevServerIfNeeded(needed) {
  if (!needed) return { close: async () => {} };
  if (await isPortListening(1420)) {
    return { close: async () => {} };
  }

  const viteBin = resolve(projectRoot, "node_modules", "vite", "bin", "vite.js");
  const viteProc = spawn(
    process.execPath,
    [viteBin, "--config", "web/vite.config.ts", "--host", "127.0.0.1", "--port", "1420"],
    {
      cwd: projectRoot,
      stdio: ["ignore", "ignore", "inherit"],
    },
  );

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await isPortListening(1420)) {
      return {
        close: async () => {
          viteProc.kill();
        },
      };
    }
    await new Promise((r) => setTimeout(r, 150));
  }

  viteProc.kill();
  throw new Error("启动本地 Vite 前端服务（端口 1420）超时");
}

function runOnce(exe, args, timeoutMs = 8_000) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(exe, args, { timeout: timeoutMs }, (error, stdout, stderr) => {
      const code =
        error && typeof error.code === "number"
          ? error.code
          : error
            ? 1
            : 0;
      if (error && error.killed) {
        rejectPromise(new Error(`执行超时：${exe} ${args.join(" ")}`));
        return;
      }
      resolvePromise({
        code,
        stdout: String(stdout ?? "").trim(),
        stderr: String(stderr ?? "").trim(),
      });
    });
  });
}

function startLauncherStubServer(dataDir, responder) {
  const token = `standalone-token-${process.pid}`;
  const server = http.createServer((req, res) => {
    const auth = req.headers["authorization"];
    if (auth !== `Bearer ${token}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "未通过令牌校验" }));
      return;
    }

    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        const payload = raw ? JSON.parse(raw) : null;
        const data = responder.handleLauncherRequest(
          req.method ?? "GET",
          req.url ?? "/status",
          payload,
        );
        const body = Buffer.from(JSON.stringify({ ok: true, data }), "utf8");
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Content-Length": String(body.length),
        });
        res.end(body);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const body = Buffer.from(
          JSON.stringify({ ok: false, error: message }),
          "utf8",
        );
        res.writeHead(400, {
          "Content-Type": "application/json",
          "Content-Length": String(body.length),
        });
        res.end(body);
      }
    });
  });

  return new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        rejectPromise(new Error("无法读取启动器桩监听端口"));
        return;
      }
      const launcherDir = join(dataDir, "launcher");
      mkdirSync(launcherDir, { recursive: true });
      writeFileSync(
        join(launcherDir, "control.json"),
        JSON.stringify({
          schemaVersion: 1,
          pid: process.pid,
          port: address.port,
          token,
          startedAt: new Date().toISOString(),
        }),
        "utf8",
      );
      resolvePromise({
        server,
        port: address.port,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

async function main() {
  const options = parseCliArgs(process.argv.slice(2));
  const { exe, needsDevServer } = resolveBinaryAndFreshness(
    options.exePath,
    options.noRebuild,
  );

  const ephemeral = options.dataDir === null;
  const dataDir =
    options.dataDir ??
    join(
      os.tmpdir(),
      options.smoke
        ? `kotana-web-console-smoke-${process.pid}`
        : "kotana-web-console-standalone",
    );

  if (options.smoke && ephemeral) {
    rmSync(dataDir, { recursive: true, force: true });
  }
  mkdirSync(dataDir, { recursive: true });

  if (options.smoke) {
    // 1. 验证生产缺参契约未被破坏（必须非零退出并提示 --data-dir）。
    const noArgsRes = await runOnce(exe, []);
    if (noArgsRes.code === 0 || !noArgsRes.stderr.includes("--data-dir")) {
      throw new Error(
        `缺参契约自检失败：期望非零退出并提示 --data-dir，实际 code=${noArgsRes.code} stderr=${noArgsRes.stderr}`,
      );
    }

    // 2. 验证启动前 --status 返回 running: false。
    const beforeStatus = await runOnce(exe, ["--data-dir", dataDir, "--status"]);
    const beforeJson = JSON.parse(beforeStatus.stdout);
    if (beforeJson.schemaVersion !== 1 || beforeJson.running !== false) {
      throw new Error(`启动前状态自检异常：${beforeStatus.stdout}`);
    }
  }

  const viteGuard = await ensureViteDevServerIfNeeded(needsDevServer);
  const responder = createStandaloneMockResponder(dataDir);
  const launcherStub = await startLauncherStubServer(dataDir, responder);

  const childArgs = ["--data-dir", dataDir, "--no-tray"];
  const child = spawn(exe, childArgs, {
    cwd: projectRoot,
    stdio: ["pipe", "pipe", "inherit"],
  });

  const servedMethods = [];
  let firstRequestResolve = null;
  const hydratedPromise = new Promise((res) => {
    firstRequestResolve = res;
  });

  // 写入握手帧，唤醒 Tauri 壳的 Bridge。
  child.stdin.write(`${JSON.stringify({ kind: "hello", schemaVersion: 1 })}\n`);

  const rl = readline.createInterface({ input: child.stdout });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let packet;
    try {
      packet = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (packet?.kind !== "request" || typeof packet.id !== "string") {
      return;
    }

    const method = String(packet.method ?? "");
    try {
      const result = responder.handleKotanaRequest(method, packet.payload ?? null);
      servedMethods.push(method);
      child.stdin.write(
        `${JSON.stringify({ kind: "response", id: packet.id, ok: true, result })}\n`,
      );
      if (servedMethods.includes("metadata.get") && firstRequestResolve) {
        firstRequestResolve();
        firstRequestResolve = null;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      child.stdin.write(
        `${JSON.stringify({ kind: "response", id: packet.id, ok: false, error: message })}\n`,
      );
    }
  });

  const exitPromise = new Promise((res) => {
    child.once("exit", (code, signal) => res({ code, signal }));
  });

  if (options.smoke) {
    const deadline = Date.now() + 12_000;
    let liveStatus = null;
    while (Date.now() < deadline) {
      const probe = await runOnce(exe, ["--data-dir", dataDir, "--status"]);
      try {
        const parsed = JSON.parse(probe.stdout);
        if (parsed.running === true) {
          liveStatus = parsed;
          if (servedMethods.includes("metadata.get")) break;
        }
      } catch {
        // 继续轮询
      }
      await Promise.race([
        hydratedPromise,
        new Promise((r) => setTimeout(r, 250)),
      ]);
      if (servedMethods.includes("metadata.get") && liveStatus?.running) break;
    }

    if (!liveStatus || liveStatus.running !== true) {
      child.kill();
      await launcherStub.close();
      await viteGuard.close();
      throw new Error("自检超时：主界面实例未进入 running=true 状态");
    }

    await runOnce(exe, ["--data-dir", dataDir, "--quit"]);
    const exited = await Promise.race([
      exitPromise,
      new Promise((_, rej) =>
        setTimeout(() => rej(new Error("发送 --quit 后进程未按时退出")), 8_000),
      ),
    ]);
    await launcherStub.close();
    await viteGuard.close();
    if (ephemeral) {
      try {
        rmSync(dataDir, { recursive: true, force: true });
      } catch {
        // WebView2 子进程句柄延迟释放时忽略临时目录清理警告
      }
    }

    rl.close();
    console.log(
      JSON.stringify({
        schemaVersion: 1,
        ok: true,
        mode: "smoke",
        exe,
        dataDir,
        pid: liveStatus.pid,
        exitCode: exited.code ?? 0,
        requestsServed: servedMethods.length,
        methods: [...new Set(servedMethods)],
      }),
    );
    process.exit(0);
  }

  console.error(
    `[standalone] Kotana 主界面已独立启动（模拟宿主在线）\n  exe: ${exe}\n  dataDir: ${dataDir}\n  关闭窗口或按 Ctrl+C 即可退出。`,
  );

  const shutdown = () => {
    try {
      child.stdin.end();
    } catch {
      // ignore
    }
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  const exited = await exitPromise;
  await launcherStub.close();
  await viteGuard.close();
  process.exit(exited.code ?? 0);
}

main().catch((error) => {
  console.error(
    `[standalone] 失败：${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
});
