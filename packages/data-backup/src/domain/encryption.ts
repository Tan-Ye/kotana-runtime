import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";
import {
  BACKUP_FORMAT,
  BackupError,
  isBackupArchive,
  type BackupArchive,
} from "./archive.js";

/** 加密归档最外层结构版本；普通归档仍使用 1，保证旧归档可读。 */
export const ENCRYPTED_ARCHIVE_SCHEMA_VERSION = 2;

/** 内容加密算法；只使用 Node 内置 crypto。 */
export const ENCRYPTION_ALGORITHM = "aes-256-gcm";

/** 口令派生函数。 */
export const ENCRYPTION_KDF = "scrypt";

/** 归档头里的 scrypt 参数。 */
export interface BackupScryptParams {
  /** CPU / 内存成本，必须是 2 的幂。 */
  readonly N: number;
  /** 块大小。 */
  readonly r: number;
  /** 并行度。 */
  readonly p: number;
  /** 派生密钥长度；AES-256 固定 32。 */
  readonly keyLength: number;
}

/** 默认 scrypt 参数；写入归档头，读取时按归档头复现。 */
export const DEFAULT_SCRYPT_PARAMS: BackupScryptParams = {
  N: 32768,
  r: 8,
  p: 1,
  keyLength: 32,
};

/** 允许读取的 scrypt 参数范围与联合内存/计算上限，避免恶意归档头触发 OOM 或 CPU DoS。 */
const MIN_SCRYPT_N = 2 ** 14;
const MAX_SCRYPT_N = 2 ** 20;
const MAX_SCRYPT_R = 32;
const MAX_SCRYPT_P = 16;
const MAX_SCRYPT_MEMORY_BYTES = 128 * 1024 * 1024;
const MAX_SCRYPT_WORK_FACTOR = 2 ** 20 * 4;
const HARD_SCRYPT_MAXMEM = 256 * 1024 * 1024;

/** 随机 salt 字节数。 */
export const SALT_BYTES = 16;

/** GCM IV 字节数；12 字节是推荐长度。 */
export const IV_BYTES = 12;

/** GCM 认证标签字节数。 */
export const AUTH_TAG_BYTES = 16;

/** 归档头里的加密参数；不含口令。 */
export interface BackupEncryptionHeader {
  readonly algorithm: typeof ENCRYPTION_ALGORITHM;
  readonly kdf: typeof ENCRYPTION_KDF;
  readonly kdfParams: BackupScryptParams;
  /** base64 编码的随机 salt。 */
  readonly salt: string;
  /** base64 编码的随机 IV。 */
  readonly iv: string;
  /** base64 编码的 GCM 认证标签。 */
  readonly authTag: string;
}

/** 加密归档的落盘结构；内容整体在 ciphertext 中。 */
export interface EncryptedBackupArchive {
  readonly format: typeof BACKUP_FORMAT;
  readonly schemaVersion: typeof ENCRYPTED_ARCHIVE_SCHEMA_VERSION;
  readonly encrypted: true;
  readonly encryption: BackupEncryptionHeader;
  /** base64 编码的 AES-256-GCM 密文。 */
  readonly ciphertext: string;
}

/** 判断一个未知值是否是结构完整的加密归档。 */
export function isEncryptedBackupArchive(
  value: unknown,
): value is EncryptedBackupArchive {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;

  if (
    record["format"] !== BACKUP_FORMAT ||
    record["encrypted"] !== true ||
    typeof record["schemaVersion"] !== "number" ||
    typeof record["ciphertext"] !== "string"
  ) {
    return false;
  }

  const header = record["encryption"];

  if (typeof header !== "object" || header === null || Array.isArray(header)) {
    return false;
  }

  const fields = header as Record<string, unknown>;
  const params = fields["kdfParams"];

  if (
    fields["algorithm"] !== ENCRYPTION_ALGORITHM ||
    fields["kdf"] !== ENCRYPTION_KDF ||
    typeof fields["salt"] !== "string" ||
    typeof fields["iv"] !== "string" ||
    typeof fields["authTag"] !== "string" ||
    typeof params !== "object" ||
    params === null ||
    Array.isArray(params)
  ) {
    return false;
  }

  const derived = params as Record<string, unknown>;

  return (
    typeof derived["N"] === "number" &&
    typeof derived["r"] === "number" &&
    typeof derived["p"] === "number" &&
    typeof derived["keyLength"] === "number"
  );
}

/**
 * 用口令把普通归档整体加密成加密归档。
 *
 * 明文是完整归档 JSON；AES-256-GCM 的 AAD 覆盖归档头（算法、参数、salt、IV），
 * 因此任何归档头篡改都会导致认证失败。口令不写入返回值、日志或归档。
 */
export function encryptArchive(
  archive: BackupArchive,
  passphrase: string,
): EncryptedBackupArchive {
  if (!passphrase) {
    throw new BackupError("password-required", "加密归档必须提供非空口令。");
  }

  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const header: Omit<BackupEncryptionHeader, "authTag"> = {
    algorithm: ENCRYPTION_ALGORITHM,
    kdf: ENCRYPTION_KDF,
    kdfParams: { ...DEFAULT_SCRYPT_PARAMS },
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
  };
  const aad = buildEncryptionAad(ENCRYPTED_ARCHIVE_SCHEMA_VERSION, header);
  const key = deriveKey(passphrase, salt, DEFAULT_SCRYPT_PARAMS);

  try {
    const cipher = createCipheriv(ENCRYPTION_ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_BYTES,
    });
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(archive), "utf8"),
      cipher.final(),
    ]);

    return {
      format: BACKUP_FORMAT,
      schemaVersion: ENCRYPTED_ARCHIVE_SCHEMA_VERSION,
      encrypted: true,
      encryption: {
        ...header,
        authTag: cipher.getAuthTag().toString("base64"),
      },
      ciphertext: ciphertext.toString("base64"),
    };
  } finally {
    key.fill(0);
  }
}

/**
 * 用口令解密加密归档。
 *
 * 口令错误、认证失败或归档头被篡改都会抛出 `decryption-failed`；
 * 错误文案不回显口令。解密成功后再做一次归档结构校验。
 */
export function decryptArchive(
  archive: EncryptedBackupArchive,
  passphrase: string,
): BackupArchive {
  if (!passphrase) {
    throw new BackupError("password-required", "该归档已加密，请输入口令。");
  }

  if (archive.schemaVersion !== ENCRYPTED_ARCHIVE_SCHEMA_VERSION) {
    throw new BackupError(
      "unsupported-version",
      `加密归档结构版本 ${archive.schemaVersion} 不受支持，当前仅支持版本 ${ENCRYPTED_ARCHIVE_SCHEMA_VERSION}。`,
    );
  }

  const header = archive.encryption;
  const params = assertSupportedScryptParams(header.kdfParams);
  const salt = decodeBase64Field(header.salt, SALT_BYTES, "salt");
  const iv = decodeBase64Field(header.iv, IV_BYTES, "iv");
  const authTag = decodeBase64Field(
    header.authTag,
    AUTH_TAG_BYTES,
    "authTag",
  );
  const ciphertext = decodeCiphertext(archive.ciphertext);
  const aad = buildEncryptionAad(archive.schemaVersion, header);
  const key = deriveKey(passphrase, salt, params);

  let plaintext: Buffer;

  try {
    const decipher = createDecipheriv(ENCRYPTION_ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new BackupError(
      "decryption-failed",
      "无法解密归档：口令错误，或归档内容已被篡改。",
    );
  } finally {
    key.fill(0);
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(plaintext.toString("utf8"));
  } catch {
    throw new BackupError(
      "decryption-failed",
      "解密后的归档内容不是有效 JSON，归档可能已损坏。",
    );
  }

  if (!isBackupArchive(parsed)) {
    throw new BackupError(
      "invalid-format",
      "解密后的归档缺少必要字段，无法恢复。",
    );
  }

  return parsed;
}

/**
 * 构造 AES-GCM 的附加认证数据。
 *
 * 字段顺序固定，读取时用同一函数复现；口令不在其中。
 */
function buildEncryptionAad(
  schemaVersion: number,
  header: Omit<BackupEncryptionHeader, "authTag">,
): Buffer {
  return Buffer.from(
    JSON.stringify({
      format: BACKUP_FORMAT,
      schemaVersion,
      encrypted: true,
      algorithm: header.algorithm,
      kdf: header.kdf,
      kdfParams: {
        N: header.kdfParams.N,
        r: header.kdfParams.r,
        p: header.kdfParams.p,
        keyLength: header.kdfParams.keyLength,
      },
      salt: header.salt,
      iv: header.iv,
    }),
    "utf8",
  );
}

/** 用 scrypt 派生 32 字节密钥。 */
function deriveKey(
  passphrase: string,
  salt: Buffer,
  params: BackupScryptParams,
): Buffer {
  return scryptSync(passphrase, salt, params.keyLength, {
    N: params.N,
    r: params.r,
    p: params.p,
    // 严格限制在硬上限内，防止恶意归档头放大内存触发 OOM。
    maxmem: Math.min(
      HARD_SCRYPT_MAXMEM,
      Math.max(64 * 1024 * 1024, 128 * params.N * params.r * 2),
    ),
  });
}

/** 校验归档头里的 scrypt 参数在允许范围内，且联合内存与计算成本不超限。 */
function assertSupportedScryptParams(
  params: BackupScryptParams,
): BackupScryptParams {
  const memoryBytes = 128 * params.N * params.r;
  const workFactor = params.N * params.r * params.p;

  if (
    !Number.isInteger(params.N) ||
    !Number.isInteger(params.r) ||
    !Number.isInteger(params.p) ||
    !Number.isInteger(params.keyLength) ||
    params.N < MIN_SCRYPT_N ||
    params.N > MAX_SCRYPT_N ||
    (params.N & (params.N - 1)) !== 0 ||
    params.r < 1 ||
    params.r > MAX_SCRYPT_R ||
    params.p < 1 ||
    params.p > MAX_SCRYPT_P ||
    params.keyLength !== 32 ||
    memoryBytes > MAX_SCRYPT_MEMORY_BYTES ||
    workFactor > MAX_SCRYPT_WORK_FACTOR
  ) {
    throw new BackupError(
      "invalid-format",
      "归档加密头无效或已被篡改：scrypt 参数超出允许范围。",
    );
  }

  return params;
}

/** 严格解码定长 base64 字段；长度不符时按归档头损坏拒绝。 */
function decodeBase64Field(
  value: string,
  expectedBytes: number,
  label: string,
): Buffer {
  const buffer = decodeBase64(value);

  if (buffer.byteLength !== expectedBytes) {
    throw new BackupError(
      "invalid-format",
      `归档加密头无效或已被篡改：${label} 长度不正确。`,
    );
  }

  return buffer;
}

/** 解码密文字段；空密文视为损坏。 */
function decodeCiphertext(value: string): Buffer {
  const buffer = decodeBase64(value);

  if (buffer.byteLength === 0) {
    throw new BackupError(
      "invalid-format",
      "归档加密头无效或已被篡改：密文为空。",
    );
  }

  return buffer;
}

/** 严格 base64 解码，拒绝非法字符。 */
function decodeBase64(value: string): Buffer {
  if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(value)) {
    throw new BackupError(
      "invalid-format",
      "归档加密头包含非法的 base64 字段。",
    );
  }

  return Buffer.from(value, "base64");
}
