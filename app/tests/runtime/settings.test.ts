import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  loadPetAutostart,
  loadPetStrictExit,
  loadProviderSettings,
  loadSettingsFile,
  SettingsFileError,
} from "../../src/runtime/settings.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("Kotana 设置文件", () => {
  it("文件不存在时返回空设置", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-settings-"));
    temporaryDirectories.push(dataDir);

    expect(loadSettingsFile(dataDir)).toEqual({ schemaVersion: 1 });
    expect(loadProviderSettings(dataDir)).toEqual({});
    expect(loadPetAutostart(dataDir)).toBe(true);
  });

  it("读取随 Kotana 启动偏好，缺省视为开启", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-settings-"));
    temporaryDirectories.push(dataDir);
    await writeFile(
      join(dataDir, "config.json"),
      `${JSON.stringify({ schemaVersion: 1, pet: { autostart: false } })}\n`,
      "utf8",
    );

    expect(loadSettingsFile(dataDir)).toEqual({
      schemaVersion: 1,
      pet: { autostart: false },
    });
    expect(loadPetAutostart(dataDir)).toBe(false);
  });

  it("旧的 pet.enabled 不参与启动判断", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-settings-"));
    temporaryDirectories.push(dataDir);
    await writeFile(
      join(dataDir, "config.json"),
      `${JSON.stringify({ schemaVersion: 1, pet: { enabled: false } })}\n`,
      "utf8",
    );

    expect(loadSettingsFile(dataDir)).toEqual({
      schemaVersion: 1,
      pet: { enabled: false },
    });
    expect(loadPetAutostart(dataDir)).toBe(true);
  });

  it("拒绝非布尔值的桌宠开关", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-settings-"));
    temporaryDirectories.push(dataDir);
    await writeFile(
      join(dataDir, "config.json"),
      `${JSON.stringify({ schemaVersion: 1, pet: { autostart: "yes" } })}\n`,
      "utf8",
    );

    expect(() => loadSettingsFile(dataDir)).toThrow("pet.autostart 必须是布尔值");
  });

  it("读取并裁剪 Provider 非敏感设置", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-settings-"));
    temporaryDirectories.push(dataDir);
    await writeFile(
      join(dataDir, "config.json"),
      `${JSON.stringify({
        schemaVersion: 1,
        provider: {
          provider: "  deepseek  ",
          model: " deepseek-chat ",
          baseUrl: " https://api.example.test ",
        },
      })}\n`,
      "utf8",
    );

    expect(loadProviderSettings(dataDir)).toEqual({
      provider: "deepseek",
      model: "deepseek-chat",
      baseUrl: "https://api.example.test",
    });
  });

  it("拒绝损坏的 JSON", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-settings-"));
    temporaryDirectories.push(dataDir);
    await writeFile(join(dataDir, "config.json"), "{", "utf8");

    expect(() => loadSettingsFile(dataDir)).toThrow(SettingsFileError);
    expect(() => loadSettingsFile(dataDir)).toThrow("不是有效 JSON");
  });

  it("拒绝不支持的 schemaVersion", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-settings-"));
    temporaryDirectories.push(dataDir);
    await writeFile(
      join(dataDir, "config.json"),
      `${JSON.stringify({ schemaVersion: 2 })}\n`,
      "utf8",
    );

    expect(() => loadSettingsFile(dataDir)).toThrow("schemaVersion 必须是 1");
  });

  it("拒绝非对象或空字段", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-settings-"));
    temporaryDirectories.push(dataDir);
    await writeFile(
      join(dataDir, "config.json"),
      `${JSON.stringify({ schemaVersion: 1, provider: [] })}\n`,
      "utf8",
    );
    expect(() => loadSettingsFile(dataDir)).toThrow("模型服务配置必须是对象");

    await writeFile(
      join(dataDir, "config.json"),
      `${JSON.stringify({
        schemaVersion: 1,
        provider: { model: "   " },
      })}\n`,
      "utf8",
    );
    expect(() => loadSettingsFile(dataDir)).toThrow("provider.model 必须是非空字符串");
  });

  it("读取并校验 pet.strictExit 兼容开关，缺省为 false", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-settings-"));
    temporaryDirectories.push(dataDir);
    expect(loadPetStrictExit(dataDir)).toBe(false);

    await writeFile(
      join(dataDir, "config.json"),
      `${JSON.stringify({ schemaVersion: 1, pet: { strictExit: true } })}\n`,
      "utf8",
    );
    expect(loadPetStrictExit(dataDir)).toBe(true);

    await writeFile(
      join(dataDir, "config.json"),
      `${JSON.stringify({ schemaVersion: 1, pet: { strictExit: "yes" } })}\n`,
      "utf8",
    );
    expect(() => loadSettingsFile(dataDir)).toThrow("pet.strictExit 必须是布尔值");
  });
});
