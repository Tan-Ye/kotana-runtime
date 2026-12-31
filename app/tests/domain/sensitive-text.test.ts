import { describe, expect, it } from "vitest";
import {
  containsCredentialOrSecret,
  redactSensitiveCredentials,
} from "../../src/domain/sensitive-text.js";

describe("sensitive-text", () => {
  it("识别并脱敏英文键值凭据、中文凭据与常见密钥前缀", () => {
    expect(containsCredentialOrSecret("qq:3908296207,password:ds123456")).toBe(
      true,
    );
    expect(redactSensitiveCredentials("qq:3908296207,password:ds123456")).toBe(
      "qq:3908296207,password:[已脱敏]",
    );

    expect(containsCredentialOrSecret("密码：ds123456")).toBe(true);
    expect(redactSensitiveCredentials("密码：ds123456")).toBe("密码：[已脱敏]");

    expect(containsCredentialOrSecret("密码是 mysecret99")).toBe(true);
    expect(redactSensitiveCredentials("密码是 mysecret99")).toBe(
      "密码是 [已脱敏]",
    );

    expect(containsCredentialOrSecret("密码 abc12345")).toBe(true);
    expect(redactSensitiveCredentials("密码 abc12345")).toBe("密码 [已脱敏]");

    expect(containsCredentialOrSecret("api_key=sk-1234567890abcdef")).toBe(true);
    expect(redactSensitiveCredentials("api_key=sk-1234567890abcdef")).toBe(
      "api_key=[已脱敏]",
    );

    expect(containsCredentialOrSecret("Bearer eyJhbGciOiJIUzI1NiJ9")).toBe(true);
    expect(redactSensitiveCredentials("Bearer eyJhbGciOiJIUzI1NiJ9")).toBe(
      "Bearer [已脱敏]",
    );

    expect(containsCredentialOrSecret("sk-proj-abcdef1234567890")).toBe(true);
    expect(redactSensitiveCredentials("sk-proj-abcdef1234567890")).toBe(
      "[已脱敏]",
    );

    // 脱敏结果幂等且不再触发敏感检测。
    const redacted = redactSensitiveCredentials("qq:3908296207,password:ds123456");
    expect(redactSensitiveCredentials(redacted)).toBe(redacted);
    expect(containsCredentialOrSecret(redacted)).toBe(false);
  });

  it("不误伤普通开发任务文案", () => {
    expect(containsCredentialOrSecret("修复登录页的密码校验 bug")).toBe(false);
    expect(containsCredentialOrSecret("修复 密码 校验 bug")).toBe(false);
    expect(containsCredentialOrSecret("把 apiKey 从配置文件移除")).toBe(false);
    expect(containsCredentialOrSecret("写一个 password validation 函数")).toBe(
      false,
    );
  });
});
