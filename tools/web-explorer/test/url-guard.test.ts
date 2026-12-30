import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isWebExplorerError } from "../src/errors.ts";
import { UrlGuard, isBlockedIp, parseIpv6Hextets, validateDomainList } from "../src/security/url-guard.ts";
import { SCHEMA_VERSION } from "../src/types.ts";
import type { DnsLookupFn } from "../src/types.ts";

/** 断言异步调用抛出指定错误码的 WebExplorerError。 */
async function assertErrorCode(fn: () => Promise<unknown>, expectedCode: string): Promise<void> {
  await assert.rejects(fn, (err: unknown) => {
    assert.ok(isWebExplorerError(err), `期望 WebExplorerError，实际为: ${String(err)}`);
    assert.equal(err.code, expectedCode);
    return true;
  });
}

describe("parseIpv6Hextets / isBlockedIp", () => {
  it("应正确解析压缩 IPv6 与内嵌 IPv4 地址", () => {
    const loopback = parseIpv6Hextets("::1");
    assert.ok(loopback !== null);
    assert.deepEqual([...loopback], [0, 0, 0, 0, 0, 0, 0, 1]);

    const mapped = parseIpv6Hextets("[::ffff:127.0.0.1]");
    assert.ok(mapped !== null);
    assert.deepEqual([...mapped], [0, 0, 0, 0, 0, 0xffff, 0x7f00, 0x0001]);

    assert.equal(parseIpv6Hextets("2001::db8::1"), null);
  });

  it("应拦截全部回环/私网/链路本地/元数据/组播 IPv4 与变形写法", () => {
    const blockedV4 = [
      "0.0.0.0",
      "0.1.2.3",
      "10.0.0.1",
      "10.255.255.254",
      "100.64.0.1",
      "127.0.0.1",
      "127.1",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.10",
      "198.18.0.1",
      "224.0.0.1",
      "240.0.0.1",
      "255.255.255.255",
      "2130706433",
      "0x7f000001",
      "0177.0.0.1",
    ];
    for (const ip of blockedV4) {
      const result = isBlockedIp(ip);
      assert.equal(result.blocked, true, `预期拦截 IPv4: ${ip}`);
    }

    assert.equal(isBlockedIp("93.184.216.34").blocked, false);
    assert.equal(isBlockedIp("8.8.8.8").blocked, false);
    assert.equal(isBlockedIp("172.32.0.1").blocked, false);
  });

  it("应拦截全部受禁 IPv6 与映射地址并放行公网 IPv6", () => {
    const blockedV6 = [
      "::",
      "::1",
      "[::1]",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "fe80::1%eth0",
      "fec0::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:169.254.169.254",
      "::ffff:8.8.8.8",
      "64:ff9b::127.0.0.1",
      "2002:7f00:0001::1",
    ];
    for (const ip of blockedV6) {
      const result = isBlockedIp(ip);
      assert.equal(result.blocked, true, `预期拦截 IPv6: ${ip}`);
    }

    assert.equal(isBlockedIp("2606:2800:220:1:248:1893:25c8:1946").blocked, false);
    assert.equal(isBlockedIp("2001:4860:4860::8888").blocked, false);
  });
});

describe("UrlGuard", () => {
  it("应放行公网 HTTP/HTTPS 与公网 IPv6 DNS 解析结果并带 schemaVersion: 1", async () => {
    const dnsLookup: DnsLookupFn = async (hostname) => {
      if (hostname === "example.com") {
        return [{ address: "93.184.216.34", family: 4 }];
      }
      return [{ address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 }];
    };
    const guard = new UrlGuard({ dnsLookup });

    const r1 = await guard.inspect("https://example.com/article?page=1");
    assert.equal(r1.schemaVersion, SCHEMA_VERSION);
    assert.equal(r1.allowed, true);
    assert.equal(r1.protocol, "https:");
    assert.equal(r1.hostname, "example.com");
    assert.deepEqual(r1.resolvedAddresses, ["93.184.216.34"]);

    const r2 = await guard.inspect("http://ipv6.example.org/");
    assert.equal(r2.schemaVersion, SCHEMA_VERSION);
    assert.deepEqual(r2.resolvedAddresses, ["2606:2800:220:1:248:1893:25c8:1946"]);
  });

  it("应拒绝非法 URL、非 http/https 协议与内嵌凭据", async () => {
    const guard = new UrlGuard({ dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }] });

    await assertErrorCode(() => guard.inspect(""), "INVALID_URL");
    await assertErrorCode(() => guard.inspect("not-a-url"), "INVALID_URL");
    await assertErrorCode(() => guard.inspect("file:///etc/passwd"), "INVALID_URL");
    await assertErrorCode(() => guard.inspect("ftp://example.com/a"), "INVALID_URL");
    await assertErrorCode(() => guard.inspect("javascript:alert(1)"), "INVALID_URL");
    await assertErrorCode(() => guard.inspect("data:text/html,hi"), "INVALID_URL");
    await assertErrorCode(() => guard.inspect("https://user:pass@example.com/"), "INVALID_URL");
  });

  it("应拦截本机/内部主机名与 URL 字面量受禁 IP", async () => {
    let dnsCalled = false;
    const guard = new UrlGuard({
      dnsLookup: async () => {
        dnsCalled = true;
        return [{ address: "93.184.216.34", family: 4 }];
      },
    });

    const blockedUrls = [
      "http://localhost/",
      "http://a.localhost/",
      "http://box.local/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://127.0.0.1/",
      "http://127.1/",
      "http://2130706433/",
      "http://0x7f000001/",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:169.254.169.254]/",
      "http://[::ffff:8.8.8.8]/",
    ];
    for (const url of blockedUrls) {
      await assertErrorCode(() => guard.inspect(url), "SSRF_BLOCKED");
    }
    assert.equal(dnsCalled, false, "字面量 IP 与受禁主机名不应触发 DNS 查询");
  });

  it("多记录 DNS 中混入任意受禁 IP 时必须拒绝；DNS 失败或空结果抛 NETWORK_ERROR", async () => {
    const mixedGuard = new UrlGuard({
      dnsLookup: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "10.0.0.5", family: 4 },
      ],
    });
    await assertErrorCode(() => mixedGuard.inspect("https://rebind.example.com/"), "SSRF_BLOCKED");

    const emptyGuard = new UrlGuard({ dnsLookup: async () => [] });
    await assertErrorCode(() => emptyGuard.inspect("https://empty.example.com/"), "NETWORK_ERROR");

    const failGuard = new UrlGuard({
      dnsLookup: async () => {
        throw new Error("ENOTFOUND");
      },
    });
    await assertErrorCode(() => failGuard.inspect("https://missing.example.com/"), "NETWORK_ERROR");
  });

  it("应严格执行 allowedDomains / blockedDomains（黑名单优先）并在构造期校验非法配置", async () => {
    const dnsLookup: DnsLookupFn = async () => [{ address: "93.184.216.34", family: 4 }];
    const guard = new UrlGuard({
      allowedDomains: ["Example.COM."],
      blockedDomains: ["secret.example.com"],
      dnsLookup,
    });

    const ok = await guard.inspect("https://docs.example.com/guide");
    assert.equal(ok.allowed, true);
    await assertErrorCode(() => guard.inspect("https://secret.example.com/"), "SSRF_BLOCKED");
    await assertErrorCode(() => guard.inspect("https://other.org/"), "SSRF_BLOCKED");

    assert.throws(() => validateDomainList(["https://example.com"], "allowedDomains"), (err: unknown) => {
      return isWebExplorerError(err) && err.code === "INVALID_CONFIG";
    });
    assert.throws(() => new UrlGuard({ allowedDomains: ["*.example.com"] }), (err: unknown) => {
      return isWebExplorerError(err) && err.code === "INVALID_CONFIG";
    });
    assert.throws(() => new UrlGuard({ blockedDomains: ["example.com:8080"] }), (err: unknown) => {
      return isWebExplorerError(err) && err.code === "INVALID_CONFIG";
    });
    assert.throws(() => new UrlGuard({ allowedDomains: [""] }), (err: unknown) => {
      return isWebExplorerError(err) && err.code === "INVALID_CONFIG";
    });
  });

  it("allowProxyFakeIp 默认关闭，开启后仅放行域名 DNS 解析到 198.18.0.0/15", async () => {
    const fakeIpDns: DnsLookupFn = async () => [{ address: "198.18.0.87", family: 4 }];
    const defaultGuard = new UrlGuard({ dnsLookup: fakeIpDns });
    await assertErrorCode(() => defaultGuard.inspect("https://example.com/"), "SSRF_BLOCKED");

    const optInGuard = new UrlGuard({ allowProxyFakeIp: true, dnsLookup: fakeIpDns });
    const allowed = await optInGuard.inspect("https://example.com/");
    assert.equal(allowed.allowed, true);
    assert.deepEqual(allowed.resolvedAddresses, ["198.18.0.87"]);

    // 字面量 Fake-IP、本机/内部域名、其他受禁网段及 IPv6 映射地址仍必须硬拦截。
    await assertErrorCode(() => optInGuard.inspect("http://198.18.0.1/"), "SSRF_BLOCKED");
    await assertErrorCode(() => optInGuard.inspect("http://localhost/"), "SSRF_BLOCKED");
    await assertErrorCode(() => optInGuard.inspect("http://a.local/"), "SSRF_BLOCKED");

    const stillBlockedDns: readonly string[] = [
      "127.0.0.1",
      "10.0.0.1",
      "169.254.169.254",
      "::ffff:198.18.0.1",
    ];
    for (const addr of stillBlockedDns) {
      const g = new UrlGuard({
        allowProxyFakeIp: true,
        dnsLookup: async () => [{ address: addr, family: addr.includes(":") ? 6 : 4 }],
      });
      await assertErrorCode(() => g.inspect("https://example.com/"), "SSRF_BLOCKED");
    }

    const mixedGuard = new UrlGuard({
      allowProxyFakeIp: true,
      dnsLookup: async () => [
        { address: "198.18.0.87", family: 4 },
        { address: "10.0.0.5", family: 4 },
      ],
    });
    await assertErrorCode(() => mixedGuard.inspect("https://example.com/"), "SSRF_BLOCKED");

    assert.throws(
      () => new UrlGuard({ allowProxyFakeIp: "true" as unknown as boolean }),
      (err: unknown) => isWebExplorerError(err) && err.code === "INVALID_CONFIG",
    );
  });
});
