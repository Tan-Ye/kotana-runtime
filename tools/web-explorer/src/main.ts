#!/usr/bin/env node
/**
 * web-explorer 独立 CLI 入口（exports["./entry"]）。
 *
 * 所有业务逻辑均复用 WebExplorer 与搜索适配器，不读取环境变量。
 * 契约：
 * - 成功时 stdout 仅输出单个 JSON 对象，退出码 0；
 * - 失败时 stderr 仅输出单个结构化错误 JSON 对象（严禁泄漏 apiKey）；
 *   参数/URL 错误退出码 2，运行期错误退出码 1。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  WEB_EXPLORER_ERROR_CODES,
  WebExplorerError,
  isWebExplorerError,
} from "./errors.ts";
import { WebExplorer } from "./explorer.ts";
import { BraveSearchProvider } from "./search/brave.ts";
import { redactSecret } from "./search/provider.ts";
import { SearxngSearchProvider } from "./search/searxng.ts";
import { TavilySearchProvider } from "./search/tavily.ts";
import type { DnsLookupFn, FetchFn, NowFn, SleepFn } from "./types.ts";

export interface CliIo {
  readonly stdout?: (chunk: string) => void;
  readonly stderr?: (chunk: string) => void;
  readonly fetchImpl?: FetchFn;
  readonly dnsLookup?: DnsLookupFn;
  readonly now?: NowFn;
  readonly sleep?: SleepFn;
}

const HELP_TEXT = `用法：web-explorer <子命令> [选项]

子命令：
  inspect --url <url> [--allowed-domain <domain>]... [--blocked-domain <domain>]...
          [--allow-proxy-fake-ip]
      仅校验 URL 协议、域名策略与 SSRF/DNS 安全性，不下载正文

  read --url <url> [--max-chars <int>] [--cache-dir <abs-path>] [--cache-ttl-ms <int>]
       [--skip-cache] [--timeout-ms <int>] [--max-bytes <int>] [--max-redirects <int>]
       [--min-domain-interval-ms <int>] [--allowed-domain <domain>]...
       [--blocked-domain <domain>]... [--allow-proxy-fake-ip] [--user-agent <ua>]
      读取网页/文本/JSON 并输出结构化元数据、干净正文、轻量 Markdown 与链接

  links --url <url> [--same-origin-only] [--timeout-ms <int>] [--max-bytes <int>]
        [--max-redirects <int>] [--min-domain-interval-ms <int>]
        [--allowed-domain <domain>]... [--blocked-domain <domain>]...
        [--allow-proxy-fake-ip] [--user-agent <ua>]
      提取规范化去重后的 http/https 链接列表

  feed --url <url> [--limit <int>] [--timeout-ms <int>] [--max-bytes <int>]
       [--max-redirects <int>] [--min-domain-interval-ms <int>]
       [--allowed-domain <domain>]... [--blocked-domain <domain>]...
       [--allow-proxy-fake-ip] [--user-agent <ua>]
      只读解析 RSS 2.0 / RSS 1.0 / Atom 1.0 订阅源

  search --query <text> --provider <searxng|brave|tavily> [--endpoint <url>]
         [--api-key <key>] [--limit <int>] [--language <lang>]
         [--search-depth <basic|advanced>] [--timeout-ms <int>]
         [--max-bytes <int>] [--user-agent <ua>]
      经显式配置的搜索源执行检索（不读取环境变量，不写入缓存）

  --help, -h
      显示帮助信息

说明：
  --allow-proxy-fake-ip  允许域名经 DNS 解析到 198.18.0.0/15（常见本机 TUN/Fake-IP 代理
                         地址池），默认关闭；URL 字面量 IP 与其余受禁网段仍硬拦截。

退出码：
  0  成功
  1  运行时或安全/门禁拦截错误（如 SSRF_BLOCKED、BLOCKED_BY_GATE、HTTP_ERROR 等）
  2  参数或 URL 非法（INVALID_CONFIG、INVALID_URL）
`;

interface ParsedArgs {
  readonly values: Map<string, string[]>;
  readonly booleans: Set<string>;
}

const VALUE_FLAGS = new Set<string>([
  "--url",
  "--max-chars",
  "--cache-dir",
  "--cache-ttl-ms",
  "--timeout-ms",
  "--max-bytes",
  "--max-redirects",
  "--min-domain-interval-ms",
  "--allowed-domain",
  "--blocked-domain",
  "--user-agent",
  "--limit",
  "--query",
  "--provider",
  "--endpoint",
  "--api-key",
  "--language",
  "--search-depth",
]);

const REPEATABLE_FLAGS = new Set<string>(["--allowed-domain", "--blocked-domain"]);

const BOOLEAN_FLAGS = new Set<string>([
  "--same-origin-only",
  "--skip-cache",
  "--allow-proxy-fake-ip",
  "--help",
  "-h",
]);

const SUBCOMMAND_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  inspect: new Set([
    "--url",
    "--allowed-domain",
    "--blocked-domain",
    "--allow-proxy-fake-ip",
    "--help",
    "-h",
  ]),
  read: new Set([
    "--url",
    "--max-chars",
    "--cache-dir",
    "--cache-ttl-ms",
    "--skip-cache",
    "--timeout-ms",
    "--max-bytes",
    "--max-redirects",
    "--min-domain-interval-ms",
    "--allowed-domain",
    "--blocked-domain",
    "--allow-proxy-fake-ip",
    "--user-agent",
    "--help",
    "-h",
  ]),
  links: new Set([
    "--url",
    "--same-origin-only",
    "--timeout-ms",
    "--max-bytes",
    "--max-redirects",
    "--min-domain-interval-ms",
    "--allowed-domain",
    "--blocked-domain",
    "--allow-proxy-fake-ip",
    "--user-agent",
    "--help",
    "-h",
  ]),
  feed: new Set([
    "--url",
    "--limit",
    "--timeout-ms",
    "--max-bytes",
    "--max-redirects",
    "--min-domain-interval-ms",
    "--allowed-domain",
    "--blocked-domain",
    "--allow-proxy-fake-ip",
    "--user-agent",
    "--help",
    "-h",
  ]),
  search: new Set([
    "--query",
    "--provider",
    "--endpoint",
    "--api-key",
    "--limit",
    "--language",
    "--search-depth",
    "--timeout-ms",
    "--max-bytes",
    "--user-agent",
    "--help",
    "-h",
  ]),
};

/** 从原始 argv 中预提取可能出现的 --api-key 值，确保解析中途报错也能脱敏。 */
function peekApiKey(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? "";
    if (token === "--api-key") {
      const next = argv[i + 1];
      if (next && next.trim().length > 0) {
        return next.trim();
      }
    } else if (token.startsWith("--api-key=")) {
      const val = token.slice("--api-key=".length).trim();
      if (val.length > 0) {
        return val;
      }
    }
  }
  return undefined;
}

/** 严格解析子命令参数。 */
function parseFlags(args: readonly string[], allowed: ReadonlySet<string>): ParsedArgs {
  const values = new Map<string, string[]>();
  const booleans = new Set<string>();

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === undefined) {
      continue;
    }
    if (!token.startsWith("-")) {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
        `不支持的位置参数: ${token}`,
      );
    }

    const eqIndex = token.indexOf("=");
    const flagName = eqIndex === -1 ? token : token.slice(0, eqIndex);
    if (!allowed.has(flagName)) {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
        `未知参数: ${flagName}`,
      );
    }

    if (BOOLEAN_FLAGS.has(flagName)) {
      if (eqIndex !== -1) {
        throw new WebExplorerError(
          WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
          `布尔参数 ${flagName} 不接受取值`,
        );
      }
      booleans.add(flagName);
      continue;
    }

    if (!VALUE_FLAGS.has(flagName)) {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
        `不支持的参数: ${flagName}`,
      );
    }

    let flagValue: string;
    if (eqIndex !== -1) {
      flagValue = token.slice(eqIndex + 1);
    } else {
      const next = args[i + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new WebExplorerError(
          WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
          `参数 ${flagName} 缺少取值`,
        );
      }
      flagValue = next;
      i += 1;
    }

    if (flagValue.length === 0) {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
        `参数 ${flagName} 不能为空`,
      );
    }

    const existing = values.get(flagName);
    if (existing !== undefined) {
      if (!REPEATABLE_FLAGS.has(flagName)) {
        throw new WebExplorerError(
          WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
          `参数 ${flagName} 不允许重复指定`,
        );
      }
      existing.push(flagValue);
    } else {
      values.set(flagName, [flagValue]);
    }
  }

  return { values, booleans };
}

function getSingleValue(parsed: ParsedArgs, flagName: string): string | undefined {
  return parsed.values.get(flagName)?.[0];
}

function requireSingleValue(parsed: ParsedArgs, flagName: string): string {
  const value = getSingleValue(parsed, flagName);
  if (value === undefined || value.trim().length === 0) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
      `缺少必需参数 ${flagName}`,
    );
  }
  return value;
}

function getOptionalIntFlag(parsed: ParsedArgs, flagName: string): number | undefined {
  const raw = getSingleValue(parsed, flagName);
  if (raw === undefined) {
    return undefined;
  }
  if (!/^-?\d+$/u.test(raw.trim())) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
      `参数 ${flagName} 必须是整数，收到: ${raw}`,
    );
  }
  const num = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(num)) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
      `参数 ${flagName} 超出安全整数范围`,
    );
  }
  return num;
}

function getDomainList(parsed: ParsedArgs, flagName: string): readonly string[] | undefined {
  const values = parsed.values.get(flagName);
  return values && values.length > 0 ? values : undefined;
}

function exitCodeForError(error: unknown): number {
  if (
    isWebExplorerError(error) &&
    (error.code === WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG ||
      error.code === WEB_EXPLORER_ERROR_CODES.INVALID_URL)
  ) {
    return 2;
  }
  return 1;
}

function formatErrorPayload(error: unknown, secretToRedact?: string): string {
  const sanitize = (text: string) => redactSecret(text, secretToRedact);
  if (isWebExplorerError(error)) {
    const serialized = error.toJSON();
    const out: {
      name: "WebExplorerError";
      code: string;
      message: string;
      statusCode?: number;
      url?: string;
      details?: Record<string, unknown>;
    } = {
      name: serialized.name,
      code: serialized.code,
      message: sanitize(serialized.message),
    };
    if (serialized.statusCode !== undefined) {
      out.statusCode = serialized.statusCode;
    }
    if (serialized.url !== undefined) {
      out.url = sanitize(serialized.url);
    }
    if (serialized.details !== undefined) {
      const safeDetails = JSON.parse(sanitize(JSON.stringify(serialized.details))) as Record<string, unknown>;
      out.details = safeDetails;
    }
    return `${JSON.stringify({ error: out }, null, 2)}\n`;
  }
  const message = error instanceof Error ? error.message : String(error);
  return `${JSON.stringify(
    {
      error: {
        name: "Error",
        code: WEB_EXPLORER_ERROR_CODES.NETWORK_ERROR,
        message: sanitize(message),
      },
    },
    null,
    2,
  )}\n`;
}

/**
 * 执行 CLI 命令并返回退出码（可供测试直接注入模拟 IO 与网络实现）。
 */
export async function runCli(argv: readonly string[], io?: CliIo): Promise<number> {
  const writeStdout = io?.stdout ?? ((chunk: string) => { process.stdout.write(chunk); });
  const writeStderr = io?.stderr ?? ((chunk: string) => { process.stderr.write(chunk); });
  const secretToRedact = peekApiKey(argv);

  try {
    if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
      writeStdout(HELP_TEXT);
      return 0;
    }

    const command = argv[0];
    if (!command || !(command in SUBCOMMAND_FLAGS)) {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
        `未知子命令: ${command ?? "(空)"}；可选值为 inspect | read | links | feed | search`,
      );
    }

    const allowedFlags = SUBCOMMAND_FLAGS[command] as ReadonlySet<string>;
    const parsed = parseFlags(argv.slice(1), allowedFlags);
    if (parsed.booleans.has("--help") || parsed.booleans.has("-h")) {
      writeStdout(HELP_TEXT);
      return 0;
    }

    const commonIo = {
      fetchImpl: io?.fetchImpl,
      dnsLookup: io?.dnsLookup,
      now: io?.now,
      sleep: io?.sleep,
    };

    let result: unknown;

    switch (command) {
      case "inspect": {
        const url = requireSingleValue(parsed, "--url");
        const explorer = new WebExplorer({
          ...commonIo,
          allowedDomains: getDomainList(parsed, "--allowed-domain"),
          blockedDomains: getDomainList(parsed, "--blocked-domain"),
          allowProxyFakeIp: parsed.booleans.has("--allow-proxy-fake-ip"),
        });
        result = await explorer.inspectUrl(url);
        break;
      }

      case "read": {
        const url = requireSingleValue(parsed, "--url");
        const explorer = new WebExplorer({
          ...commonIo,
          cacheDir: getSingleValue(parsed, "--cache-dir"),
          cacheTtlMs: getOptionalIntFlag(parsed, "--cache-ttl-ms"),
          timeoutMs: getOptionalIntFlag(parsed, "--timeout-ms"),
          maxBytes: getOptionalIntFlag(parsed, "--max-bytes"),
          maxRedirects: getOptionalIntFlag(parsed, "--max-redirects"),
          minDomainIntervalMs: getOptionalIntFlag(parsed, "--min-domain-interval-ms"),
          allowedDomains: getDomainList(parsed, "--allowed-domain"),
          blockedDomains: getDomainList(parsed, "--blocked-domain"),
          allowProxyFakeIp: parsed.booleans.has("--allow-proxy-fake-ip"),
          userAgent: getSingleValue(parsed, "--user-agent"),
        });
        result = await explorer.readPage(url, {
          maxChars: getOptionalIntFlag(parsed, "--max-chars"),
          skipCache: parsed.booleans.has("--skip-cache"),
        });
        break;
      }

      case "links": {
        const url = requireSingleValue(parsed, "--url");
        const explorer = new WebExplorer({
          ...commonIo,
          timeoutMs: getOptionalIntFlag(parsed, "--timeout-ms"),
          maxBytes: getOptionalIntFlag(parsed, "--max-bytes"),
          maxRedirects: getOptionalIntFlag(parsed, "--max-redirects"),
          minDomainIntervalMs: getOptionalIntFlag(parsed, "--min-domain-interval-ms"),
          allowedDomains: getDomainList(parsed, "--allowed-domain"),
          blockedDomains: getDomainList(parsed, "--blocked-domain"),
          allowProxyFakeIp: parsed.booleans.has("--allow-proxy-fake-ip"),
          userAgent: getSingleValue(parsed, "--user-agent"),
        });
        result = await explorer.extractLinks(url, {
          sameOriginOnly: parsed.booleans.has("--same-origin-only"),
        });
        break;
      }

      case "feed": {
        const url = requireSingleValue(parsed, "--url");
        const explorer = new WebExplorer({
          ...commonIo,
          timeoutMs: getOptionalIntFlag(parsed, "--timeout-ms"),
          maxBytes: getOptionalIntFlag(parsed, "--max-bytes"),
          maxRedirects: getOptionalIntFlag(parsed, "--max-redirects"),
          minDomainIntervalMs: getOptionalIntFlag(parsed, "--min-domain-interval-ms"),
          allowedDomains: getDomainList(parsed, "--allowed-domain"),
          blockedDomains: getDomainList(parsed, "--blocked-domain"),
          allowProxyFakeIp: parsed.booleans.has("--allow-proxy-fake-ip"),
          userAgent: getSingleValue(parsed, "--user-agent"),
        });
        result = await explorer.readFeed(url, {
          limit: getOptionalIntFlag(parsed, "--limit"),
        });
        break;
      }

      case "search": {
        const query = requireSingleValue(parsed, "--query");
        const providerName = requireSingleValue(parsed, "--provider").trim().toLowerCase();
        const endpoint = getSingleValue(parsed, "--endpoint");
        const apiKey = getSingleValue(parsed, "--api-key");
        const timeoutMs = getOptionalIntFlag(parsed, "--timeout-ms");
        const maxBytes = getOptionalIntFlag(parsed, "--max-bytes");
        const userAgent = getSingleValue(parsed, "--user-agent");
        const searchDepth = getSingleValue(parsed, "--search-depth");

        let searchProvider;
        if (providerName === "searxng") {
          if (!endpoint) {
            throw new WebExplorerError(
              WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
              "searxng 搜索源必须显式传入 --endpoint",
            );
          }
          searchProvider = new SearxngSearchProvider({
            endpoint,
            timeoutMs,
            maxBytes,
            userAgent,
            fetchImpl: io?.fetchImpl,
          });
        } else if (providerName === "brave") {
          if (!apiKey) {
            throw new WebExplorerError(
              WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
              "brave 搜索源必须显式传入 --api-key",
            );
          }
          searchProvider = new BraveSearchProvider({
            apiKey,
            endpoint,
            timeoutMs,
            maxBytes,
            userAgent,
            fetchImpl: io?.fetchImpl,
          });
        } else if (providerName === "tavily") {
          if (!apiKey) {
            throw new WebExplorerError(
              WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
              "tavily 搜索源必须显式传入 --api-key",
            );
          }
          searchProvider = new TavilySearchProvider({
            apiKey,
            endpoint,
            searchDepth: searchDepth as "basic" | "advanced" | undefined,
            timeoutMs,
            maxBytes,
            userAgent,
            fetchImpl: io?.fetchImpl,
          });
        } else {
          throw new WebExplorerError(
            WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
            `不支持的搜索源 --provider ${providerName}；可选值为 searxng | brave | tavily`,
          );
        }

        const explorer = new WebExplorer({
          ...commonIo,
          searchProvider,
        });
        result = await explorer.search(query, {
          limit: getOptionalIntFlag(parsed, "--limit"),
          language: getSingleValue(parsed, "--language"),
        });
        break;
      }

      default:
        throw new WebExplorerError(
          WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
          `未知子命令: ${command}`,
        );
    }

    writeStdout(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (error) {
    writeStderr(formatErrorPayload(error, secretToRedact));
    return exitCodeForError(error);
  }
}

/** Windows 下路径盘符可能存在大小写差异，统一按规范路径比对是否作为主进程直接执行。 */
function isDirectExecution(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }
  const currentFile = path.resolve(fileURLToPath(import.meta.url));
  const invokedFile = path.resolve(entryArg);
  if (process.platform === "win32") {
    return currentFile.toLowerCase() === invokedFile.toLowerCase();
  }
  return currentFile === invokedFile;
}

if (isDirectExecution()) {
  const code = await runCli(process.argv.slice(2));
  process.exitCode = code;
}
