import { mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileHomeSpace } from "../../../src/adapters/persistence/file-home-space.js";
import { HOME_SUBDIRECTORIES } from "../../../src/domain/life.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(prefix = "kotana-home-space-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("FileHomeSpace", () => {
  it("幂等创建 8 个标准个人空间子目录", async () => {
    const dataDir = await makeTempDir();
    const home = new FileHomeSpace({ dataDir });
    await home.ensureLayout();
    await home.ensureLayout();

    const entries = await readdir(join(dataDir, "home"));
    for (const dir of HOME_SUBDIRECTORIES) {
      expect(entries).toContain(dir);
    }
  });

  it("支持本地书籍分块断点续读且完整拼回原文", async () => {
    const dataDir = await makeTempDir();
    const home = new FileHomeSpace({ dataDir });
    await home.ensureLayout();

    const bookContent = [
      "# 测试小书",
      "",
      "## 第一章 起步",
      "第一段讲的是持续存在需要真实记录。",
      "第二段讲的是计划不等于已经发生的事情。",
      "",
      "## 第二章 深入",
      "第三段讲的是阅读应当保留章节断点与思考依据。",
      "第四段讲的是每一次重启都应该接着真实进度继续。",
    ].join("\n");
    await writeFile(join(dataDir, "home", "Books", "guide.md"), bookContent, "utf8");

    const books = await home.listBooks();
    expect(books).toHaveLength(1);
    expect(books[0]?.relativePath).toBe("Books/guide.md");

    let offset = 0;
    let rebuilt = "";
    let guard = 0;
    while (guard < 10) {
      guard += 1;
      const chunk = await home.readBookChunk("Books/guide.md", offset, 100);
      expect(chunk.startOffset).toBe(offset);
      rebuilt += chunk.text;
      offset = chunk.nextOffset;
      if (chunk.completed) break;
    }

    expect(rebuilt).toBe(bookContent);
  });

  it("写入笔记不覆盖同名文件，日记支持追加", async () => {
    const dataDir = await makeTempDir();
    const home = new FileHomeSpace({ dataDir });

    const note1 = await home.writeNoteFile({
      subdir: "Notes",
      fileName: "reflection.md",
      content: "第一版笔记",
    });
    const note2 = await home.writeNoteFile({
      subdir: "Notes",
      fileName: "reflection.md",
      content: "第二版笔记",
    });
    expect(note1.relativePath).toBe("Notes/reflection.md");
    expect(note2.relativePath).toBe("Notes/reflection-2.md");
    expect(await home.readTextFile(note1.relativePath)).toBe("第一版笔记");
    expect(await home.readTextFile(note2.relativePath)).toBe("第二版笔记");

    const d1 = await home.writeNoteFile({
      subdir: "Diary",
      fileName: "2026-12-29.md",
      content: "早上读了一段。",
      append: true,
    });
    const d2 = await home.writeNoteFile({
      subdir: "Diary",
      fileName: "2026-12-29.md",
      content: "下午整理了记忆。",
      append: true,
    });
    expect(d1.appended).toBe(false);
    expect(d2.appended).toBe(true);
    const diaryText = await home.readTextFile("Diary/2026-12-29.md");
    expect(diaryText).toContain("早上读了一段。");
    expect(diaryText).toContain("下午整理了记忆。");
  });

  it("拒绝路径穿越、绝对路径与符号链接越界", async () => {
    const dataDir = await makeTempDir();
    const outsideDir = await makeTempDir("kotana-home-outside-");
    await writeFile(join(outsideDir, "secret.md"), "top-secret", "utf8");

    const home = new FileHomeSpace({ dataDir });
    await home.ensureLayout();

    await expect(home.readTextFile("Books/../../secret.md")).rejects.toMatchObject({
      code: "PATH_ESCAPE",
    });
    await expect(home.readTextFile("C:/Windows/win.ini")).rejects.toMatchObject({
      code: "PATH_ESCAPE",
    });
    await expect(home.readTextFile("Unknown/file.txt")).rejects.toMatchObject({
      code: "INVALID_PATH",
    });

    const linkPath = join(dataDir, "home", "Books", "escape");
    try {
      await symlink(
        outsideDir,
        linkPath,
        process.platform === "win32" ? "junction" : "dir",
      );
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        (error as NodeJS.ErrnoException).code === "EPERM"
      ) {
        return;
      }
      throw error;
    }

    await expect(home.readTextFile("Books/escape/secret.md")).rejects.toMatchObject({
      code: "PATH_ESCAPE",
    });
  });
});
