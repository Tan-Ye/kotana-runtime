import { describe, expect, it } from "vitest";
import {
  comparePetVersions,
  isPetVersionNewer,
  normalizePetVersion,
} from "../../src/runtime/pet-version.js";

describe("桌宠版本比较", () => {
  it("去掉 v 前缀", () => {
    expect(normalizePetVersion(" v0.4.9 ")).toBe("0.4.9");
  });

  it("按数字段比较而不是字符串比较", () => {
    expect(comparePetVersions("0.4.10", "0.4.9")).toBeGreaterThan(0);
    expect(comparePetVersions("0.4.9", "0.4.10")).toBeLessThan(0);
    expect(comparePetVersions("0.4.9", "0.4.9")).toBe(0);
  });

  it("正式版高于同号预发布版", () => {
    expect(comparePetVersions("0.4.9", "0.4.9-beta.1")).toBeGreaterThan(0);
    expect(comparePetVersions("0.4.9-beta.2", "0.4.9-beta.1")).toBeGreaterThan(0);
  });

  it("支持 v 前缀判断更新", () => {
    expect(isPetVersionNewer("v0.5.0", "0.4.9")).toBe(true);
    expect(isPetVersionNewer("0.4.9", "0.4.9")).toBe(false);
  });
});
