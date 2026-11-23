import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** .env 加载选项。 */
export interface DotEnvOptions {
  /** .env 文件路径，默认是当前工作目录下的 .env。 */
  readonly path?: string;
  /** 接收环境变量的对象，默认是 process.env。 */
  readonly env?: NodeJS.ProcessEnv;
  /** 是否覆盖已经存在的环境变量，默认不覆盖。 */
  readonly override?: boolean;
}

/**
 * 加载一个简单的 dotenv 文件。
 *
 * CLI 只需要支持本地开发配置，因此这里不引入额外依赖；已存在的
 * 系统环境变量默认优先于 .env 文件中的值。
 */
export function loadDotEnv(options: DotEnvOptions = {}): readonly string[] {
  const filePath = resolve(options.path ?? ".env");
  const env = options.env ?? process.env;
  const override = options.override ?? false;
  let content: string;

  try {
    content = readFileSync(filePath, "utf8");
  } catch (error) {
    if (isFileNotFoundError(error)) {
      return [];
    }

    throw error;
  }

  const loadedKeys: string[] = [];

  for (const line of content.split(/\r?\n/)) {
    const parsed = parseDotEnvLine(line);

    if (!parsed || (!override && env[parsed.key] !== undefined)) {
      continue;
    }

    env[parsed.key] = parsed.value;
    loadedKeys.push(parsed.key);
  }

  return loadedKeys;
}

/** 解析 .env 中的一行键值。 */
function parseDotEnvLine(
  line: string,
): { readonly key: string; readonly value: string } | undefined {
  const trimmed = line.trim();

  if (!trimmed || trimmed.startsWith("#")) {
    return undefined;
  }

  const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);

  if (!match) {
    return undefined;
  }

  const key = match[1];
  const rawValue = match[2] ?? "";

  if (!key) {
    return undefined;
  }

  return { key, value: unquoteDotEnvValue(rawValue) };
}

/** 去除 .env 值的引号，并处理未加引号值后的注释。 */
function unquoteDotEnvValue(value: string): string {
  const trimmed = value.trim();

  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }

  return trimmed.replace(/\s+#.*$/, "").trim();
}

/** 判断错误是否为文件不存在。 */
function isFileNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
