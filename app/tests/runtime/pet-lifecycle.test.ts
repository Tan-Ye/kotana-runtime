import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PetRuntime,
  handlePetUnexpectedExit,
  shouldStartPetForMode,
  startPetWithPolicy,
} from "../../src/runtime/pet-runtime.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("LIF-001 桌宠生命周期解耦", () => {
  it("headless 模式即使开启 autostart 也不拉起桌宠", () => {
    expect(
      shouldStartPetForMode({
        mode: "headless",
        petAutostart: true,
      }),
    ).toMatchObject({ start: false });
    expect(
      shouldStartPetForMode({
        mode: "desktop",
        petAutostart: true,
      }),
    ).toEqual({ start: true });
    expect(
      shouldStartPetForMode({
        mode: "desktop",
        petAutostart: true,
        noPet: true,
      }),
    ).toMatchObject({ start: false });
    expect(
      shouldStartPetForMode({
        mode: "desktop",
        petAutostart: false,
      }),
    ).toMatchObject({ start: false });
  });

  it("桌宠启动失败默认降级记录诊断而不抛错退出核心", async () => {
    const logs: string[] = [];
    const result = await startPetWithPolicy({
      pet: {
        start: async () => {
          throw new Error("未找到 kotana-pet.exe");
        },
      },
      strictExit: false,
      log: (_level, message) => logs.push(message),
    });

    expect(result.started).toBe(false);
    expect(result.degraded).toBe(true);
    expect(result.error?.message).toBe("未找到 kotana-pet.exe");
    expect(logs.join("\n")).toContain("已降级为无桌宠模式继续运行");
  });

  it("strictExit=true 时桌宠启动失败保留原有抛错退出行为", async () => {
    await expect(
      startPetWithPolicy({
        pet: {
          start: async () => {
            throw new Error("未找到 kotana-pet.exe");
          },
        },
        strictExit: true,
        log: () => undefined,
      }),
    ).rejects.toThrow("未找到 kotana-pet.exe");
  });

  it("桌宠运行中异常退出默认降级不退出核心；strictExit=true 触发退出回调", () => {
    const onStrictExit = vi.fn();
    const onDegraded = vi.fn();
    const error = new Error("进程崩溃（退出码 1）");

    const degradedOutcome = handlePetUnexpectedExit({
      error,
      strictExit: false,
      log: () => undefined,
      onDegraded,
      onStrictExit,
    });
    expect(degradedOutcome).toEqual({ degraded: true, exited: false });
    expect(onDegraded).toHaveBeenCalledTimes(1);
    expect(onStrictExit).not.toHaveBeenCalled();

    const strictOutcome = handlePetUnexpectedExit({
      error,
      strictExit: true,
      log: () => undefined,
      onDegraded,
      onStrictExit,
    });
    expect(strictOutcome).toEqual({ degraded: true, exited: true });
    expect(onStrictExit).toHaveBeenCalledWith(error);
  });

  it("PetRuntime 启动失败时记录 degraded 与 lastError，stop() 后复位诊断状态", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-pet-degrade-"));
    tempDirs.push(dataDir);

    const pet = new PetRuntime({
      dataDir,
      environment: "production",
      env: { KOTANA_PET_EXE: join(dataDir, "missing-kotana-pet.exe") },
      log: () => undefined,
    });

    await expect(pet.start()).rejects.toThrow("找不到自研桌宠程序");
    expect(pet.degraded).toBe(true);
    expect(pet.lastError).toContain("找不到自研桌宠程序");
    expect(pet.getStatus()).toMatchObject({
      running: false,
      degraded: true,
    });

    await pet.stop();
    expect(pet.degraded).toBe(false);
    expect(pet.lastError).toBeUndefined();
  });
});
