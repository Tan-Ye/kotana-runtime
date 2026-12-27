import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { KotanaPetProcess } from "../src/adapters/pet/kotana-pet-process.js";
import { PetSettingsStore } from "../src/adapters/pet/pet-settings-store.js";
import {
  hasUsablePetSkins,
  resolveSkinIdForProvider,
} from "../src/runtime/pet-runtime.js";

class FakeChildProcess extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = 42424;
  exitCode: number | null = null;
  killed = false;

  kill(): boolean {
    this.killed = true;
    this.exitCode = 0;
    this.emit("exit", 0, null);
    return true;
  }
}

describe("KotanaPetProcess 与 PetSettingsStore", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("启动时校验绝对路径，就绪后支持下发命令与订阅自定义事件流", async () => {
    const root = mkdtempSync(join(tmpdir(), "kotana-pet-proc-"));
    tempDirs.push(root);
    const fakeExe = join(root, "kotana-pet.exe");
    const runtimeDir = join(root, "pet-rt");
    const skinsDir = join(root, "skins");
    writeFileSync(fakeExe, "stub");
    const store = new PetSettingsStore(root);
    await store.save({ ...(await store.load()), skinId: "deepseek" });

    const child = new FakeChildProcess();
    const writtenCommands: string[] = [];
    child.stdin.on("data", (chunk: Buffer) => {
      writtenCommands.push(chunk.toString("utf8"));
    });

    const proc = new KotanaPetProcess({
      exePath: fakeExe,
      runtimeDir,
      skinsDir: root,
      spawn: (() => child as unknown as ChildProcess) as unknown as typeof import("node:child_process").spawn,
    });

    const customEvents: Array<{ name: string; payload?: unknown }> = [];
    proc.onCustom("console.toggle", (ev) => {
      customEvents.push({ name: ev.name, payload: ev.payload });
    });
    const settingsChanged: Array<{ layerMode?: string }> = [];
    proc.on("settings.changed", (ev) => {
      settingsChanged.push(ev);
    });

    const startPromise = proc.start();
    child.stdout.write(
      `${JSON.stringify({
        event: "ready",
        payload: {
          schemaVersion: 1,
          pid: 42424,
          runtimeDir,
          skinsDir: root,
          skinId: "deepseek",
          skins: [],
        },
      })}\n`,
    );

    const ready = await startPromise;
    expect(ready.skinId).toBe("deepseek");
    expect(proc.running).toBe(true);

    proc.showBubble({ text: "你好 Kotana" });
    proc.setState("busy");
    proc.setMenuItems([
      { id: "toggle-console", label: "打开值班台", event: "console.toggle" },
    ]);

    child.stdout.write(
      `${JSON.stringify({
        event: "custom",
        payload: {
          name: "console.toggle",
          source: "menu",
          itemId: "toggle-console",
          payload: { open: true },
        },
      })}\n`,
    );
    child.stdout.write(
      `${JSON.stringify({
        event: "settings.changed",
        payload: { layerMode: "bottom" },
      })}\n`,
    );

    await new Promise((r) => setTimeout(r, 20));
    expect(customEvents).toEqual([
      { name: "console.toggle", payload: { open: true } },
    ]);
    expect(settingsChanged).toEqual([{ layerMode: "bottom" }]);
    expect(writtenCommands.join("")).toContain('"cmd":"bubble.show"');
    expect(writtenCommands.join("")).toContain('"cmd":"menu.set"');

    // 优雅关闭
    const stopPromise = proc.stop();
    child.exitCode = 0;
    child.emit("exit", 0, null);
    await stopPromise;
    expect(proc.running).toBe(false);
    expect(skinsDir).toBeTruthy();
  });

  it("PetSettingsStore 持久化并安全钳制数值范围", async () => {
    const root = mkdtempSync(join(tmpdir(), "kotana-pet-settings-"));
    tempDirs.push(root);
    const store = new PetSettingsStore(root);

    const initial = await store.load();
    expect(initial.skinId).toBe("deepseek");
    expect(initial.skinMode).toBe("manual");
    expect(initial.layerMode).toBe("topmost");

    const updated = await store.update({
      skinId: "claude",
      skinMode: "follow-provider",
      layerMode: "bottom",
      scale: 99,
      volume: -1,
      position: { x: 120.4, y: 240.6, monitor: "DISPLAY1" },
    });
    expect(updated.skinId).toBe("claude");
    expect(updated.skinMode).toBe("follow-provider");
    expect(updated.layerMode).toBe("bottom");
    expect(updated.scale).toBe(3.0);
    expect(updated.volume).toBe(0);
    expect(updated.position).toEqual({ x: 120, y: 241, monitor: "DISPLAY1" });

    const reloaded = await store.load();
    expect(reloaded).toEqual(updated);

    // 旧文件缺省或非法 layerMode 时安全回退到 topmost
    writeFileSync(
      store.filePath,
      JSON.stringify({ schemaVersion: 1, skinId: "deepseek", layerMode: "invalid" }),
    );
    expect((await store.load()).layerMode).toBe("topmost");
  });

  it("hasUsablePetSkins 准确识别空目录、残缺 manifest 与可用素材包", () => {
    const root = mkdtempSync(join(tmpdir(), "kotana-pet-skins-"));
    tempDirs.push(root);

    // 不存在的目录
    expect(hasUsablePetSkins(join(root, "missing"))).toBe(false);

    // 空目录
    const emptyDir = join(root, "empty");
    mkdirSync(emptyDir, { recursive: true });
    expect(hasUsablePetSkins(emptyDir)).toBe(false);

    // 只有 manifest.json 没有 spritesheet/*.webp 的残缺目录
    const partialUpstream = join(root, "partial");
    mkdirSync(join(partialUpstream, "pets", "dsh"), { recursive: true });
    writeFileSync(join(partialUpstream, "pets", "dsh", "manifest.json"), "{}");
    expect(hasUsablePetSkins(partialUpstream)).toBe(false);

    // 补上实际 .webp 精灵表后应返回 true
    mkdirSync(join(partialUpstream, "pets", "dsh", "spritesheet"), { recursive: true });
    writeFileSync(join(partialUpstream, "pets", "dsh", "spritesheet", "idle.webp"), "fake");
    expect(hasUsablePetSkins(partialUpstream)).toBe(true);

    // 原生 skin.json + images/*.png
    const nativeSkins = join(root, "native");
    mkdirSync(join(nativeSkins, "gemini", "images"), { recursive: true });
    writeFileSync(join(nativeSkins, "gemini", "skin.json"), "{}");
    expect(hasUsablePetSkins(nativeSkins)).toBe(false);
    writeFileSync(join(nativeSkins, "gemini", "images", "idle.png"), "fake");
    expect(hasUsablePetSkins(nativeSkins)).toBe(true);
  });

  it("resolveSkinIdForProvider 按服务商精准匹配皮肤包", () => {
    const sampleSkins = [
      {
        id: "claude-pet",
        name: "Claude",
        provider: "anthropic",
        baseSize: { width: 462, height: 260 },
        bubbleTheme: { accent: "#d97757", background: "#fff", text: "#222" },
        slots: {},
        categories: {},
        actions: [],
        memes: [],
      },
      {
        id: "dsh-pet",
        name: "蓝毛小女仆",
        provider: "deepseek",
        baseSize: { width: 462, height: 260 },
        bubbleTheme: { accent: "#4f8cff", background: "#fff", text: "#222" },
        slots: {},
        categories: {},
        actions: [],
        memes: [],
      },
      {
        id: "gemini-pet",
        name: "Gemini",
        provider: "google",
        baseSize: { width: 462, height: 260 },
        bubbleTheme: { accent: "#4285f4", background: "#fff", text: "#222" },
        slots: {},
        categories: {},
        actions: [],
        memes: [],
      },
    ];
    expect(resolveSkinIdForProvider("deepseek", sampleSkins)).toBe("dsh-pet");
    expect(resolveSkinIdForProvider("gemini", sampleSkins)).toBe("gemini-pet");
    expect(resolveSkinIdForProvider("google", sampleSkins)).toBe("gemini-pet");
    expect(resolveSkinIdForProvider("claude", sampleSkins)).toBe("claude-pet");
    expect(resolveSkinIdForProvider("anthropic", sampleSkins)).toBe("claude-pet");
    expect(resolveSkinIdForProvider("unknown-provider", sampleSkins)).toBeUndefined();
  });
});
