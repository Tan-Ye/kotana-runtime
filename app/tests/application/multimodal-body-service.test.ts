import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileMultimodalStore } from "../../src/adapters/persistence/file-multimodal-store.js";
import { MultimodalBodyService } from "../../src/application/multimodal-body-service.js";
import { createRuntime } from "../../src/runtime/create-runtime.js";
import { createWebConsoleService } from "../../src/runtime/web-console-service.js";
import type { CognitionGateway } from "../../src/ports/cognition-gateway.js";
import type { ExperienceService } from "../../src/application/experience-service.js";
import type { HostActionExecutor } from "../../src/ports/host-action-executor.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "kotana-mm-"));
  tempDirs.push(dir);
  return dir;
}

function makeTinyPng(): Buffer {
  const buf = Buffer.alloc(32);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(320, 16);
  buf.writeUInt32BE(240, 20);
  return buf;
}

function makeTinyWav(): Buffer {
  const buf = Buffer.alloc(44);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + 32000, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(32000, 40);
  return buf;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createHarness(options?: {
  readonly paused?: boolean;
  readonly resolveAppLaunch?: ConstructorParameters<typeof MultimodalBodyService>[0]["resolveAppLaunch"];
}) {
  const dir = createTempDir();
  const homeRoot = join(dir, "home");
  const workspaceDir = join(dir, "allowed-notes");
  mkdirSync(join(homeRoot, "Pictures"), { recursive: true });
  mkdirSync(join(homeRoot, "Music"), { recursive: true });
  mkdirSync(workspaceDir, { recursive: true });

  const complete = vi.fn(async () => ({
    content: "识别文字：你好世界",
    toolCalls: [],
    finishReason: "stop" as const,
  }));
  const recordExperience = vi.fn(async () => ({ id: "exp-1" }));
  const hostRun = vi.fn(async () => ({
    ok: true,
    action: "browser.open",
    target: "default",
    durationMs: 10,
  }));
  const speak = vi.fn(async () => ({ spoken: true, engine: "mock-tts" }));

  const gateway = {
    name: "mock-gateway",
    complete,
  } as unknown as CognitionGateway;

  const service = new MultimodalBodyService({
    store: new FileMultimodalStore({ dataDir: dir }),
    homeRoot,
    cognitionGateway: gateway,
    experienceService: { recordExperience } as unknown as ExperienceService,
    hostActionExecutor: { run: hostRun } as HostActionExecutor,
    ...(options?.resolveAppLaunch === undefined
      ? {}
      : { resolveAppLaunch: options.resolveAppLaunch }),
    executionControl: { isPaused: () => options?.paused === true },
    speechSynthesizer: {
      name: "mock-tts",
      isAvailable: () => true,
      speak,
    },
    now: () => "2026-12-30T11:00:00.000Z",
  });

  return { dir, homeRoot, workspaceDir, service, complete, recordExperience, hostRun, speak };
}

describe("MultimodalBodyService (Stage 5.5)", () => {
  it("local_only 图片绝不外发云端，vision_ocr 通过网关并写入证据链", async () => {
    const { homeRoot, service, complete, recordExperience } = createHarness();
    writeFileSync(join(homeRoot, "Pictures", "diary-photo.png"), makeTinyPng());
    writeFileSync(join(homeRoot, "Pictures", "board.png"), makeTinyPng());

    const localRecord = await service.inspectImage({
      source: "home",
      relativePath: "diary-photo.png",
      mode: "vision_ocr",
      privacy: "local_only",
    });
    expect(localRecord.usedCloudApi).toBe(false);
    expect(localRecord.metadata.width).toBe(320);
    expect(complete).not.toHaveBeenCalled();

    const ocrRecord = await service.inspectImage({
      source: "home",
      relativePath: "board.png",
      mode: "vision_ocr",
      privacy: "private",
    });
    expect(ocrRecord.usedCloudApi).toBe(true);
    expect(ocrRecord.extractedText).toBe("识别文字：你好世界");
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: [
          expect.objectContaining({ kind: "image", mimeType: "image/png" }),
        ],
        metadata: expect.objectContaining({ purpose: "vision.ocr" }),
      }),
    );
    expect(recordExperience).toHaveBeenCalledTimes(2);
  });

  it("音频本地解析元信息，未接入语音转写时诚实说明不伪造文本", async () => {
    const { homeRoot, service } = createHarness();
    writeFileSync(join(homeRoot, "Music", "clip.wav"), makeTinyWav());

    await service.updateSettings({ audioOutboundEnabled: true });
    const record = await service.inspectAudio({
      source: "home",
      relativePath: "clip.wav",
      mode: "audio_transcribe",
      privacy: "private",
    });
    expect(record.usedCloudApi).toBe(false);
    expect(record.metadata).toEqual({
      format: "wav",
      channels: 1,
      sampleRate: 16000,
      durationSec: 1,
    });
    expect(record.summary).toContain("未接入可用语音转写能力");
    expect(record.transcript).toBeUndefined();
  });

  it("受控空间默认关闭、支持开放目录读/写不覆写并阻断敏感文件与路径穿越", async () => {
    const { workspaceDir, service, speak, hostRun } = createHarness();
    writeFileSync(join(workspaceDir, "memo.md"), "hello note", "utf8");
    writeFileSync(join(workspaceDir, ".env"), "SECRET=123", "utf8");

    // 1. 默认关闭
    const blockedOff = await service.executeBodyAction({
      action: { kind: "speech.speak", text: "你好" },
    });
    expect(blockedOff.status).toBe("blocked");
    expect(blockedOff.error).toBe("BODY_DISABLED");

    // 2. 登记目录需要 confirm=true
    await expect(
      service.addAuthorizedRoot({
        path: workspaceDir,
        label: "笔记空间",
        permission: "read_write",
        confirm: false,
      }),
    ).rejects.toThrow("confirm=true");

    const root = await service.addAuthorizedRoot({
      path: workspaceDir,
      label: "笔记空间",
      permission: "read_write",
      confirm: true,
    });

    await service.updateSettings({
      bodyEnabled: true,
      ttsEnabled: true,
      capabilities: {
        workspace_read: true,
        workspace_write: true,
        host_open_url: true,
        speech_tts: true,
      },
    });

    // 3. 读取普通文件正常，敏感文件与 .. 越界被阻断
    const readOk = await service.executeBodyAction({
      action: { kind: "workspace.read_text", rootId: root.id, relativePath: "memo.md" },
    });
    expect(readOk.status).toBe("completed");
    expect(readOk.outputPreview).toBe("hello note");

    const readEnv = await service.executeBodyAction({
      action: { kind: "workspace.read_text", rootId: root.id, relativePath: ".env" },
    });
    expect(readEnv.status).toBe("blocked");
    expect(readEnv.error).toBe("SENSITIVE_FILE");

    const escape = await service.executeBodyAction({
      action: { kind: "workspace.read_text", rootId: root.id, relativePath: "../outside.txt" },
    });
    expect(escape.status).toBe("failed");

    // 4. 写入需要 confirm=true 且不覆写已有文件
    const writeNoConfirm = await service.executeBodyAction({
      action: {
        kind: "workspace.write_note",
        rootId: root.id,
        fileName: "memo.md",
        content: "second version",
      },
      confirm: false,
    });
    expect(writeNoConfirm.status).toBe("blocked");
    expect(writeNoConfirm.error).toBe("CONFIRM_REQUIRED");

    const writeOk = await service.executeBodyAction({
      action: {
        kind: "workspace.write_note",
        rootId: root.id,
        fileName: "memo.md",
        content: "second version",
      },
      confirm: true,
    });
    expect(writeOk.status).toBe("completed");
    expect(writeOk.outputPreview).toBe("memo-2.md");
    expect(readFileSync(join(workspaceDir, "memo.md"), "utf8")).toBe("hello note");
    expect(readFileSync(join(workspaceDir, "memo-2.md"), "utf8")).toBe("second version");

    // 5. 安全 URL 与 TTS
    const unsafeUrl = await service.executeBodyAction({
      action: { kind: "host.open_url", url: "file:///C:/Windows/win.ini" },
      confirm: true,
    });
    expect(unsafeUrl.status).toBe("blocked");
    expect(hostRun).not.toHaveBeenCalled();

    const safeUrl = await service.executeBodyAction({
      action: { kind: "host.open_url", url: "https://example.com" },
      confirm: true,
    });
    expect(safeUrl.status).toBe("completed");
    expect(hostRun).toHaveBeenCalledTimes(1);

    const ttsOk = await service.executeBodyAction({
      action: { kind: "speech.speak", text: "你好，测试播报" },
    });
    expect(ttsOk.status).toBe("completed");
    expect(speak).toHaveBeenCalledTimes(1);
  });

  it("急停暂停状态下拦截所有受控空间操作", async () => {
    const { service } = createHarness({ paused: true });
    await service.updateSettings({
      bodyEnabled: true,
      ttsEnabled: true,
      capabilities: { speech_tts: true },
    });
    const receipt = await service.executeBodyAction({
      action: { kind: "speech.speak", text: "暂停中不应发声" },
    });
    expect(receipt.status).toBe("blocked");
    expect(receipt.error).toBe("PAUSED");
  });

  it("评审回归：关闭开关时拒绝读取开放目录媒体、..notes.md 不误判越界", async () => {
    const { workspaceDir, service } = createHarness();
    writeFileSync(join(workspaceDir, "photo.png"), makeTinyPng());
    writeFileSync(join(workspaceDir, "..notes.md"), "dotdot prefix ok", "utf8");

    const root = await service.addAuthorizedRoot({
      path: workspaceDir,
      label: "媒体目录",
      permission: "read",
      confirm: true,
    });

    await expect(
      service.inspectImage({
        source: "workspace",
        rootId: root.id,
        relativePath: "photo.png",
        mode: "metadata_only",
      }),
    ).rejects.toThrow("未开启");

    await service.updateSettings({
      bodyEnabled: true,
      capabilities: { workspace_read: true },
    });

    const readPrefix = await service.executeBodyAction({
      action: { kind: "workspace.read_text", rootId: root.id, relativePath: "..notes.md" },
    });
    expect(readPrefix.status).toBe("completed");
    expect(readPrefix.outputPreview).toBe("dotdot prefix ok");
  });

  it("评审回归：host.launch_app 强制走软件白名单校验并忽略外部路径", async () => {
    const resolveAppLaunch = vi.fn(async (name: string) => {
      if (name === "notepad") {
        return {
          ok: true as const,
          target: {
            id: "notepad",
            name: "记事本",
            path: "C:/Windows/notepad.exe",
          },
        };
      }
      return { ok: false as const, reason: `「${name}」不在可调用软件名单中` };
    });
    const { service, hostRun } = createHarness({ resolveAppLaunch });
    await service.updateSettings({
      bodyEnabled: true,
      capabilities: { host_launch_app: true },
    });

    const denied = await service.executeBodyAction({
      action: { kind: "host.launch_app", target: "cmd.exe" },
      confirm: true,
    });
    expect(denied.status).toBe("blocked");
    expect(denied.error).toBe("APP_NOT_ALLOWED");
    expect(hostRun).not.toHaveBeenCalled();

    const allowed = await service.executeBodyAction({
      action: { kind: "host.launch_app", target: "notepad" },
      confirm: true,
    });
    expect(allowed.status).toBe("completed");
    expect(hostRun).toHaveBeenCalledWith({
      action: "app.launch",
      target: "notepad",
      path: "C:/Windows/notepad.exe",
      risk: "low",
    });

    // V1.1-M1: 命中底层死线（system-settings）即使 confirm=true 仍硬拦截
    const hardBlocked = await service.executeBodyAction({
      action: { kind: "host.launch_app", target: "修改系统注册表" },
      confirm: true,
    });
    expect(hardBlocked.status).toBe("blocked");
    expect(hardBlocked.error).toBe("system-settings");

    // V1.1-M1: 可审批高风险词未 confirm=true 时拦截并提示 CONFIRM_REQUIRED
    const needConfirm = await service.executeBodyAction({
      action: { kind: "host.launch_app", target: "删除临时目录" },
      confirm: false,
    });
    expect(needConfirm.status).toBe("blocked");
    expect(needConfirm.error).toBe("CONFIRM_REQUIRED");
  });

  it("评审回归：控制面拦截 body.root.add 缺 confirm=true 及 body.action.execute 非法入参", async () => {
    const dir = createTempDir();
    const runtime = createRuntime({
      config: {
        environment: "development",
        mode: "headless",
        dataDir: dir,
        installDir: dir,
      },
      providerConfig: {
        provider: "fake",
        model: "fake-model",
        baseUrl: "http://localhost",
        timeoutMs: 5_000,
      },
    });
    const consoleService = createWebConsoleService(runtime);

    await expect(
      consoleService.handle("body.root.add", {
        path: dir,
        label: "无确认目录",
        permission: "read",
      }),
    ).rejects.toThrow("confirm=true");

    await expect(
      consoleService.handle("body.action.execute", {
        action: { kind: "shell.exec", cmd: "whoami" },
        confirm: true,
      }),
    ).rejects.toThrow("不支持的受控空间动作类型");

    await expect(
      consoleService.handle("body.action.execute", {
        action: { kind: "speech.speak" },
        confirm: false,
      }),
    ).rejects.toThrow("action.text");
  });
});
