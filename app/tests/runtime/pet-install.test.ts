import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PetStartupError,
  petExecutableName,
  resolveDevelopmentPet,
} from "../../src/runtime/pet-install.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

/** 建一个符合 Electron 目录结构的假桌宠。 */
async function createFakePet(root: string): Promise<void> {
  await mkdir(join(root, "resources"), { recursive: true });
  await writeFile(join(root, petExecutableName()), "");
  await writeFile(join(root, "resources", "app.asar"), "");
}

describe.runIf(process.platform === "win32")("开发环境桌宠检测", () => {
  it("源码版本与构建版本一致时返回安装信息", async () => {
    const source = await mkdtemp(join(tmpdir(), "kotana-pet-source-"));
    temporaryDirectories.push(source);
    await writeFile(join(source, "package.json"), JSON.stringify({ version: "0.4.9" }));
    await mkdir(join(source, "dist-app"), { recursive: true });
    await createFakePet(join(source, "dist-app", "win-unpacked"));
    await writeFile(
      join(source, "dist-app", "version.json"),
      JSON.stringify({ version: "0.4.9" }),
    );

    const install = resolveDevelopmentPet({ KOTANA_PET_SOURCE_DIR: source });
    expect(install.version).toBe("0.4.9");
    expect(install.source).toBe("development");
  });

  it("源码更新后要求重新打包", async () => {
    const source = await mkdtemp(join(tmpdir(), "kotana-pet-stale-"));
    temporaryDirectories.push(source);
    await writeFile(join(source, "package.json"), JSON.stringify({ version: "0.5.0" }));
    await mkdir(join(source, "dist-app"), { recursive: true });
    await createFakePet(join(source, "dist-app", "win-unpacked"));
    await writeFile(
      join(source, "dist-app", "version.json"),
      JSON.stringify({ version: "0.4.9" }),
    );

    expect(() => resolveDevelopmentPet({ KOTANA_PET_SOURCE_DIR: source })).toThrowError(
      /重新执行.*pet:build/u,
    );
  });

  it("没有构建产物时给出明确提示", async () => {
    const source = await mkdtemp(join(tmpdir(), "kotana-pet-missing-"));
    temporaryDirectories.push(source);
    await writeFile(join(source, "package.json"), JSON.stringify({ version: "0.4.9" }));

    try {
      resolveDevelopmentPet({ KOTANA_PET_SOURCE_DIR: source });
      throw new Error("应当抛出 PetStartupError");
    } catch (error) {
      expect(error).toBeInstanceOf(PetStartupError);
      expect((error as PetStartupError).code).toBe("PET_NOT_BUILT");
    }
  });
});
