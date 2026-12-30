import { lookup as dnsPromisesLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { WEB_EXPLORER_ERROR_CODES, WebExplorerError } from "../errors.ts";
import { SCHEMA_VERSION } from "../types.ts";
import type { DnsLookupFn, InspectUrlResult } from "../types.ts";

/** 常见本机、局域网与云元数据保留主机名（均直接按 SSRF 拦截）。 */
const BLOCKED_EXACT_HOSTNAMES = new Set<string>([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
]);

const BLOCKED_HOSTNAME_SUFFIXES = [".localhost", ".local"] as const;

interface Ipv4Cidr {
  readonly base: number;
  readonly mask: number;
  readonly label: string;
  readonly isProxyFakeIpRange?: boolean;
}

function makeIpv4Cidr(
  a: number,
  b: number,
  c: number,
  d: number,
  prefix: number,
  label: string,
  isProxyFakeIpRange?: boolean,
): Ipv4Cidr {
  const base = (((a << 24) | (b << 16) | (c << 8) | d) >>> 0);
  const mask = prefix === 0 ? 0 : ((0xffffffff << (32 - prefix)) >>> 0);
  return { base: (base & mask) >>> 0, mask, label, isProxyFakeIpRange };
}

/** 拦截的 IPv4 CIDR 网段集合（回环、私网、CGNAT、链路本地、云元数据、组播与保留段）。 */
const BLOCKED_IPV4_CIDRS: readonly Ipv4Cidr[] = [
  makeIpv4Cidr(0, 0, 0, 0, 8, "0.0.0.0/8 (未指定/本网络)"),
  makeIpv4Cidr(10, 0, 0, 0, 8, "10.0.0.0/8 (私网)"),
  makeIpv4Cidr(100, 64, 0, 0, 10, "100.64.0.0/10 (运营商级 NAT)"),
  makeIpv4Cidr(127, 0, 0, 0, 8, "127.0.0.0/8 (回环地址)"),
  makeIpv4Cidr(169, 254, 0, 0, 16, "169.254.0.0/16 (链路本地/云元数据)"),
  makeIpv4Cidr(172, 16, 0, 0, 12, "172.16.0.0/12 (私网)"),
  makeIpv4Cidr(192, 168, 0, 0, 16, "192.168.0.0/16 (私网)"),
  makeIpv4Cidr(198, 18, 0, 0, 15, "198.18.0.0/15 (基准测试保留)", true),
  makeIpv4Cidr(224, 0, 0, 0, 4, "224.0.0.0/4 (组播)"),
  makeIpv4Cidr(240, 0, 0, 0, 4, "240.0.0.0/4 (保留/广播)"),
];

export interface UrlGuardOptions {
  /** 允许访问的域名白名单（精确或子域名匹配）。 */
  readonly allowedDomains?: readonly string[];
  /** 禁止访问的域名黑名单（优先级高于白名单）。 */
  readonly blockedDomains?: readonly string[];
  /**
   * 允许域名经 DNS 解析到 198.18.0.0/15（常见本机 TUN/Fake-IP 代理地址池），默认 false。
   * URL 字面量 IP（如 http://198.18.0.1/）与其余受禁网段仍硬拦截。
   */
  readonly allowProxyFakeIp?: boolean;
  /** 可注入的 DNS 解析函数，默认使用 node:dns/promises 的全记录解析。 */
  readonly dnsLookup?: DnsLookupFn;
}

/**
 * 校验并规范化域名策略列表；发现非法项立即抛出 INVALID_CONFIG。
 */
export function validateDomainList(
  domains: readonly string[] | undefined,
  fieldName: string,
): readonly string[] {
  if (domains === undefined) {
    return [];
  }
  if (!Array.isArray(domains)) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
      `${fieldName} 必须是字符串数组`,
      { details: { fieldName } },
    );
  }
  const normalized: string[] = [];
  for (const item of domains) {
    if (typeof item !== "string") {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
        `${fieldName} 中存在非字符串域名规则`,
        { details: { fieldName } },
      );
    }
    const trimmed = item.trim().toLowerCase().replace(/\.+$/u, "");
    if (
      trimmed.length === 0 ||
      /[\s/?#]/u.test(trimmed) ||
      trimmed.includes("://") ||
      trimmed.includes("*")
    ) {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
        `${fieldName} 存在非法域名规则: ${item}`,
        { details: { fieldName, value: item } },
      );
    }
    // 允许裸 IPv6 地址（需不带方括号），其余含冒号的值视为携带端口而拒绝。
    const unbracketed = stripIpv6Brackets(trimmed);
    const isIpv6Rule = unbracketed.includes(":") && parseIpv6Hextets(unbracketed) !== null;
    if (unbracketed.includes(":") && !isIpv6Rule) {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
        `${fieldName} 不应包含端口或非法冒号: ${item}`,
        { details: { fieldName, value: item } },
      );
    }
    if (!normalized.includes(unbracketed)) {
      normalized.push(unbracketed);
    }
  }
  return normalized;
}

/** 去除 IPv6 字面量外层的方括号。 */
function stripIpv6Brackets(host: string): string {
  if (host.startsWith("[") && host.endsWith("]")) {
    return host.slice(1, -1);
  }
  return host;
}

/**
 * 解析标准点分十进制 IPv4（如 127.0.0.1），返回 32 位无符号整数；失败返回 null。
 */
function parseCanonicalIpv4Uint32(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return null;
  }
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/u.test(part)) {
      return null;
    }
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) {
      return null;
    }
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

/**
 * 解析兼容缩写/十六进制/八进制的 IPv4（仅用于直接调用 isBlockedIp 的防御性校验）。
 */
function parseIpv4Uint32(ip: string): number | null {
  const canonical = parseCanonicalIpv4Uint32(ip);
  if (canonical !== null) {
    return canonical;
  }
  // 拒绝明显不是数字 IP 的主机名。
  if (!/^[0-9a-fxA-FX.]+$/u.test(ip)) {
    return null;
  }
  const parts = ip.split(".");
  if (parts.length < 1 || parts.length > 4) {
    return null;
  }
  const parsed: number[] = [];
  for (const part of parts) {
    if (part.length === 0) {
      return null;
    }
    let num: number;
    if (/^0[xX][0-9a-fA-F]+$/u.test(part)) {
      num = Number.parseInt(part.slice(2), 16);
    } else if (/^0[0-7]+$/u.test(part)) {
      num = Number.parseInt(part.slice(1), 8);
    } else if (/^\d+$/u.test(part)) {
      num = Number.parseInt(part, 10);
    } else {
      return null;
    }
    if (!Number.isFinite(num) || num < 0) {
      return null;
    }
    parsed.push(num);
  }
  const last = parsed[parsed.length - 1];
  if (last === undefined) {
    return null;
  }
  const maxLast = 2 ** (8 * (5 - parsed.length));
  if (last >= maxLast) {
    return null;
  }
  for (let i = 0; i < parsed.length - 1; i += 1) {
    const octet = parsed[i];
    if (octet === undefined || octet > 255) {
      return null;
    }
  }
  let result = 0;
  for (let i = 0; i < parsed.length - 1; i += 1) {
    const octet = parsed[i] ?? 0;
    result = ((result << 8) | octet) >>> 0;
  }
  if (parsed.length === 1) {
    return last >>> 0;
  }
  const shift = 8 * (5 - parsed.length);
  return (((result << (shift - 8)) >>> 0) + last) >>> 0;
}

/**
 * 解析 IPv6 地址为 8 个 16 位组（支持 `::` 压缩与内嵌点分十进制 IPv4 后缀）。
 */
export function parseIpv6Hextets(ip: string): Uint16Array | null {
  const cleaned = stripIpv6Brackets(ip.trim());
  if (cleaned.length === 0 || cleaned.includes("%")) {
    return null;
  }

  let working = cleaned;
  let embeddedIpv4: readonly [number, number] | null = null;

  // 若尾部包含点分 IPv4（如 ::ffff:127.0.0.1），先折算为最后两个 16 位组。
  const lastColon = working.lastIndexOf(":");
  if (lastColon === -1) {
    return null;
  }
  const tail = working.slice(lastColon + 1);
  if (tail.includes(".")) {
    const ipv4 = parseCanonicalIpv4Uint32(tail);
    if (ipv4 === null) {
      return null;
    }
    embeddedIpv4 = [(ipv4 >>> 16) & 0xffff, ipv4 & 0xffff];
    working = `${working.slice(0, lastColon + 1)}0:0`;
  }

  const doubleColonParts = working.split("::");
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseGroups = (segment: string): number[] | null => {
    if (segment.length === 0) {
      return [];
    }
    const items = segment.split(":");
    const groups: number[] = [];
    for (const item of items) {
      if (!/^[0-9a-fA-F]{1,4}$/u.test(item)) {
        return null;
      }
      groups.push(Number.parseInt(item, 16));
    }
    return groups;
  };

  let fullGroups: number[];
  if (doubleColonParts.length === 2) {
    const left = parseGroups(doubleColonParts[0] ?? "");
    const right = parseGroups(doubleColonParts[1] ?? "");
    if (left === null || right === null) {
      return null;
    }
    const missing = 8 - (left.length + right.length);
    if (missing < 1) {
      return null;
    }
    fullGroups = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    const groups = parseGroups(doubleColonParts[0] ?? "");
    if (groups === null || groups.length !== 8) {
      return null;
    }
    fullGroups = groups;
  }

  if (embeddedIpv4 !== null) {
    fullGroups[6] = embeddedIpv4[0];
    fullGroups[7] = embeddedIpv4[1];
  }

  return Uint16Array.from(fullGroups);
}

/** 校验 32 位 IPv4 地址是否落在受禁网段内。 */
function checkBlockedIpv4Uint32(
  ipv4: number,
  allowProxyFakeIp = false,
): { readonly blocked: boolean; readonly reason?: string } {
  for (const cidr of BLOCKED_IPV4_CIDRS) {
    if (allowProxyFakeIp && cidr.isProxyFakeIpRange) {
      continue;
    }
    if (((ipv4 & cidr.mask) >>> 0) === cidr.base) {
      return { blocked: true, reason: `命中受禁 IPv4 网段 ${cidr.label}` };
    }
  }
  return { blocked: false };
}

/**
 * 判断 IPv4 / IPv6 地址是否属于禁止访问的回环、私网、链路本地、云元数据或映射地址。
 */
export function isBlockedIp(
  ip: string,
  options?: { readonly allowProxyFakeIp?: boolean },
): { readonly blocked: boolean; readonly reason?: string } {
  const cleaned = stripIpv6Brackets(ip.trim());
  if (cleaned.length === 0) {
    return { blocked: true, reason: "空 IP 地址" };
  }
  if (cleaned.includes("%")) {
    return { blocked: true, reason: "禁止包含 zone ID 的 IPv6 地址" };
  }

  if (cleaned.includes(":")) {
    const h = parseIpv6Hextets(cleaned);
    if (h === null) {
      return { blocked: true, reason: "无法解析的 IPv6 地址" };
    }
    const h0 = h[0] ?? 0;
    const h1 = h[1] ?? 0;
    const h2 = h[2] ?? 0;
    const h3 = h[3] ?? 0;
    const h4 = h[4] ?? 0;
    const h5 = h[5] ?? 0;
    const h6 = h[6] ?? 0;
    const h7 = h[7] ?? 0;

    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0 && h6 === 0 && h7 === 0) {
      return { blocked: true, reason: "命中未指定地址 ::/128" };
    }
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0 && h6 === 0 && h7 === 1) {
      return { blocked: true, reason: "命中回环地址 ::1/128" };
    }
    // 统一拦截所有 IPv4 映射地址 ::ffff:*（避免绕过 IPv4 策略）。
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
      return { blocked: true, reason: "命中 IPv4 映射地址 ::ffff:0:0/96" };
    }
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) {
      return { blocked: true, reason: "命中 IPv4 转换地址 ::ffff:0:0:0/96" };
    }
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
      return { blocked: true, reason: "命中已弃用 IPv4 兼容地址 ::/96" };
    }
    // NAT64 熟知前缀 64:ff9b::/96：按内嵌 IPv4 复核。
    if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
      const embedded = (((h6 << 16) | h7) >>> 0);
      const v4Check = checkBlockedIpv4Uint32(embedded);
      if (v4Check.blocked) {
        return { blocked: true, reason: `命中 NAT64 内嵌受禁地址 (${v4Check.reason ?? ""})` };
      }
    }
    if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0x0001) {
      return { blocked: true, reason: "命中本地 NAT64 前缀 64:ff9b:1::/48" };
    }
    // 6to4 前缀 2002::/16：按内嵌 IPv4 复核。
    if (h0 === 0x2002) {
      const embedded = (((h1 << 16) | h2) >>> 0);
      const v4Check = checkBlockedIpv4Uint32(embedded);
      if (v4Check.blocked) {
        return { blocked: true, reason: `命中 6to4 内嵌受禁地址 (${v4Check.reason ?? ""})` };
      }
    }
    if ((h0 & 0xfe00) === 0xfc00) {
      return { blocked: true, reason: "命中唯一本地地址 fc00::/7" };
    }
    if ((h0 & 0xffc0) === 0xfe80) {
      return { blocked: true, reason: "命中链路本地地址 fe80::/10" };
    }
    if ((h0 & 0xffc0) === 0xfec0) {
      return { blocked: true, reason: "命中站点本地保留地址 fec0::/10" };
    }
    if ((h0 & 0xff00) === 0xff00) {
      return { blocked: true, reason: "命中组播地址 ff00::/8" };
    }
    if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) {
      return { blocked: true, reason: "命中丢弃前缀 100::/64" };
    }
    return { blocked: false };
  }

  const ipv4 = parseIpv4Uint32(cleaned);
  if (ipv4 === null) {
    return { blocked: true, reason: "无法解析的 IP 地址" };
  }
  return checkBlockedIpv4Uint32(ipv4, options?.allowProxyFakeIp === true);
}

/** 精确匹配域名或其子域名。 */
function matchesDomainRule(hostname: string, rule: string): boolean {
  return hostname === rule || hostname.endsWith(`.${rule}`);
}

/** 默认全记录 DNS 解析器。 */
const defaultDnsLookup: DnsLookupFn = async (hostname: string) => {
  const records = await dnsPromisesLookup(hostname, { all: true, verbatim: true });
  return records.map((rec) => ({ address: rec.address, family: rec.family }));
};

/**
 * URL 与 SSRF 安全守卫：校验协议白名单、域名策略、本机主机名与 DNS 全量 IP 记录。
 */
export class UrlGuard {
  private readonly allowedDomains: readonly string[];
  private readonly blockedDomains: readonly string[];
  private readonly allowProxyFakeIp: boolean;
  private readonly dnsLookup: DnsLookupFn;

  constructor(options?: UrlGuardOptions) {
    this.allowedDomains = validateDomainList(options?.allowedDomains, "allowedDomains");
    this.blockedDomains = validateDomainList(options?.blockedDomains, "blockedDomains");
    if (options?.allowProxyFakeIp !== undefined && typeof options.allowProxyFakeIp !== "boolean") {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
        "allowProxyFakeIp 必须是布尔值",
        { details: { allowProxyFakeIp: options.allowProxyFakeIp } },
      );
    }
    this.allowProxyFakeIp = options?.allowProxyFakeIp === true;
    if (options?.dnsLookup !== undefined && typeof options.dnsLookup !== "function") {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
        "dnsLookup 必须是函数",
      );
    }
    this.dnsLookup = options?.dnsLookup ?? defaultDnsLookup;
  }

  /**
   * 校验单个 URL 是否允许发起只读 HTTP(S) 请求；不下载正文。
   */
  async inspect(inputUrl: string): Promise<InspectUrlResult> {
    if (typeof inputUrl !== "string" || inputUrl.trim().length === 0) {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_URL,
        "URL 不能为空",
      );
    }

    let parsed: URL;
    try {
      parsed = new URL(inputUrl);
    } catch (error) {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_URL,
        `无效的 URL: ${inputUrl}`,
        { cause: error },
      );
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_URL,
        `仅允许 http/https 协议，收到: ${parsed.protocol}`,
        { url: parsed.toString() },
      );
    }

    if (parsed.username !== "" || parsed.password !== "") {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_URL,
        "禁止在 URL 中携带用户名或密码凭据",
      );
    }

    const safeNormalizedUrl = parsed.toString();
    const unbracketedHost = stripIpv6Brackets(parsed.hostname.toLowerCase()).replace(/\.+$/u, "");
    if (unbracketedHost.length === 0) {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_URL,
        "URL 缺少有效主机名",
        { url: safeNormalizedUrl },
      );
    }

    // 检查本机与云元数据主机名。
    if (
      BLOCKED_EXACT_HOSTNAMES.has(unbracketedHost) ||
      BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => unbracketedHost.endsWith(suffix))
    ) {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.SSRF_BLOCKED,
        `禁止访问本机或内部主机名: ${unbracketedHost}`,
        { url: safeNormalizedUrl, details: { hostname: unbracketedHost } },
      );
    }

    // 黑名单优先于白名单。
    for (const rule of this.blockedDomains) {
      if (matchesDomainRule(unbracketedHost, rule)) {
        throw new WebExplorerError(
          WEB_EXPLORER_ERROR_CODES.SSRF_BLOCKED,
          `目标域名命中 blockedDomains 策略: ${unbracketedHost}`,
          { url: safeNormalizedUrl, details: { hostname: unbracketedHost, rule } },
        );
      }
    }

    if (this.allowedDomains.length > 0) {
      const matched = this.allowedDomains.some((rule) => matchesDomainRule(unbracketedHost, rule));
      if (!matched) {
        throw new WebExplorerError(
          WEB_EXPLORER_ERROR_CODES.SSRF_BLOCKED,
          `目标域名不在 allowedDomains 白名单内: ${unbracketedHost}`,
          { url: safeNormalizedUrl, details: { hostname: unbracketedHost } },
        );
      }
    }

    const isLiteralIp =
      isIP(unbracketedHost) !== 0 ||
      unbracketedHost.includes(":") ||
      parseIpv4Uint32(unbracketedHost) !== null;

    let resolvedAddresses: string[];
    if (isLiteralIp) {
      const check = isBlockedIp(unbracketedHost);
      if (check.blocked) {
        throw new WebExplorerError(
          WEB_EXPLORER_ERROR_CODES.SSRF_BLOCKED,
          `禁止访问目标 IP ${unbracketedHost}: ${check.reason ?? "受禁网段"}`,
          { url: safeNormalizedUrl, details: { address: unbracketedHost, reason: check.reason } },
        );
      }
      resolvedAddresses = [unbracketedHost];
    } else {
      let records;
      try {
        records = await this.dnsLookup(unbracketedHost);
      } catch (error) {
        throw new WebExplorerError(
          WEB_EXPLORER_ERROR_CODES.NETWORK_ERROR,
          `DNS 解析失败 (${unbracketedHost}): ${error instanceof Error ? error.message : String(error)}`,
          { url: safeNormalizedUrl, cause: error, details: { hostname: unbracketedHost } },
        );
      }

      if (!Array.isArray(records) || records.length === 0) {
        throw new WebExplorerError(
          WEB_EXPLORER_ERROR_CODES.NETWORK_ERROR,
          `DNS 解析未返回任何 IP 记录: ${unbracketedHost}`,
          { url: safeNormalizedUrl, details: { hostname: unbracketedHost } },
        );
      }

      resolvedAddresses = [];
      for (const record of records) {
        const address = record.address;
        const check = isBlockedIp(address, { allowProxyFakeIp: this.allowProxyFakeIp });
        if (check.blocked) {
          throw new WebExplorerError(
            WEB_EXPLORER_ERROR_CODES.SSRF_BLOCKED,
            `主机 ${unbracketedHost} 解析到受禁地址 ${address}: ${check.reason ?? "受禁网段"}`,
            {
              url: safeNormalizedUrl,
              details: { hostname: unbracketedHost, address, reason: check.reason },
            },
          );
        }
        if (!resolvedAddresses.includes(address)) {
          resolvedAddresses.push(address);
        }
      }
    }

    return {
      schemaVersion: SCHEMA_VERSION,
      inputUrl,
      normalizedUrl: safeNormalizedUrl,
      protocol: parsed.protocol,
      hostname: unbracketedHost,
      port: parsed.port,
      resolvedAddresses,
      allowed: true,
    };
  }
}
