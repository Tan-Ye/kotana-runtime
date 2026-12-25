import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * QQ 机器人凭据。
 *
 * @typedef {object} QqCredentials
 * @property {string} appId QQ 开放平台 AppID。
 * @property {string} appSecret QQ 开放平台 AppSecret。
 * @property {string} [allowOpenid] 扫码绑定人的 openid；用于私聊白名单。
 */

/**
 * 凭据文件格式。
 *
 * @typedef {QqCredentials & { schemaVersion: 1, type: "qq-credentials" }} StoredQqCredentials
 */

/** 凭据文件相对 dataDir 的路径。 */
export const QQ_CREDENTIALS_FILE = path.join("channels", "qq", "credentials.json");

/** 解析凭据文件路径。 */
export function resolveQqCredentialsPath(dataDir) {
  return path.join(dataDir, QQ_CREDENTIALS_FILE);
}

/**
 * 读取 QQ 凭据。
 *
 * 文件不存在或内容不完整时返回 null，不抛异常——「没绑定」是正常状态。
 *
 * @param {string} dataDir
 * @returns {Promise<QqCredentials | null>}
 */
export async function readQqCredentials(dataDir) {
  const filePath = resolveQqCredentialsPath(dataDir);

  let raw;

  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (isMissingFileError(error)) {
      return null;
    }

    throw error;
  }

  let parsed;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isRecord(parsed)) {
    return null;
  }

  const appId = readString(parsed["appId"]);
  const appSecret = readString(parsed["appSecret"]);

  if (!appId || !appSecret) {
    return null;
  }

  const allowOpenid = readString(parsed["allowOpenid"]);

  return {
    appId,
    appSecret,
    ...(allowOpenid === undefined ? {} : { allowOpenid }),
  };
}

/**
 * 写入 QQ 凭据。
 *
 * 只写本地数据目录，不打印也不返回密钥内容；文件权限尽量收紧到 0600。
 *
 * @param {string} dataDir
 * @param {QqCredentials} credentials
 * @returns {Promise<string>}
 */
export async function writeQqCredentials(dataDir, credentials) {
  const filePath = resolveQqCredentialsPath(dataDir);
  await mkdir(path.dirname(filePath), { recursive: true });

  /** @type {StoredQqCredentials} */
  const stored = {
    schemaVersion: 1,
    type: "qq-credentials",
    appId: credentials.appId,
    appSecret: credentials.appSecret,
    ...(credentials.allowOpenid === undefined
      ? {}
      : { allowOpenid: credentials.allowOpenid }),
  };

  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, `${JSON.stringify(stored, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await renameWithRetry(tempPath, filePath);
  } finally {
    await rm(tempPath, { force: true }).catch(() => undefined);
  }

  return filePath;
}

/**
 * 删除 QQ 凭据；返回是否真的删掉了文件。
 *
 * @param {string} dataDir
 * @returns {Promise<boolean>}
 */
export async function deleteQqCredentials(dataDir) {
  const filePath = resolveQqCredentialsPath(dataDir);

  try {
    await rm(filePath);
    return true;
  } catch (error) {
    if (isMissingFileError(error)) {
      return false;
    }

    throw error;
  }
}

/** Windows 上目标文件被占用时 rename 可能短暂失败，重试几次。 */
async function renameWithRetry(from, to) {
  let lastError;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function isMissingFileError(error) {
  return (
    typeof error === "object" &&
    error !== null &&
    (/** @type {{ code?: unknown }} */ (error).code === "ENOENT")
  );
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
