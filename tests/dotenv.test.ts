import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadDotEnv } from "../src/runtime/dotenv.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("本地 dotenv 加载器", () => {
  it("加载键值、引号和 export 语法，并默认不覆盖环境变量", async () => {
    const directory = await mkdtemp(join(tmpdir(), "kotana-dotenv-"));
    temporaryDirectories.push(directory);
    const filePath = join(directory, ".env");
    await writeFile(
      filePath,
      "KOTANA_MODEL=deepseek-chat\nexport KOTANA_API_KEY=secret\nEXISTING=from-file\n",
      "utf8",
    );
    const env: NodeJS.ProcessEnv = { EXISTING: "from-env" };

    expect(loadDotEnv({ path: filePath, env })).toEqual([
      "KOTANA_MODEL",
      "KOTANA_API_KEY",
    ]);
    expect(env).toMatchObject({
      KOTANA_MODEL: "deepseek-chat",
      KOTANA_API_KEY: "secret",
      EXISTING: "from-env",
    });
  });

  it("文件不存在时返回空列表", () => {
    expect(loadDotEnv({ path: "missing-kotana.env", env: {} })).toEqual([]);
  });
});
