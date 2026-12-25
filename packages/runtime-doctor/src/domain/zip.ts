/**
 * 极简 zip 写入器。
 *
 * 诊断包只需要「一组内存中文件 -> 一个 zip Buffer」，不引入第三方依赖。
 * 采用标准 local file header + central directory + EOCD 结构，按需启用 DEFLATE 压缩；
 * 单文件受 2 MiB 上限约束，不需要 zip64。
 */
import { deflateRawSync } from "node:zlib";
import { RuntimeDoctorError } from "./errors.js";

/** 一个待写入的文件。 */
export interface ZipInputFile {
  /** 包内 POSIX 相对路径。 */
  readonly path: string;
  readonly content: Uint8Array;
}

/** CRC32 查表。 */
const CRC_TABLE = createCrcTable();

/** 计算 CRC32。 */
export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 创建一个标准 zip Buffer（可压缩内容自动使用 DEFLATE，否则 STORE）。 */
export function createZip(
  files: readonly ZipInputFile[],
  now = new Date(),
): Buffer {
  if (files.length > 0xffff) {
    throw new RuntimeDoctorError(
      "INVALID_ZIP_INPUT",
      `zip 文件数量超过 65535 上限：${files.length}`,
    );
  }

  const { time, date } = dosDateTime(now);
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  const seenNames = new Set<string>();
  let offset = 0;

  for (const file of files) {
    const normalizedPath = normalizeZipPath(file.path);
    if (seenNames.has(normalizedPath)) {
      throw new RuntimeDoctorError(
        "INVALID_ZIP_INPUT",
        `zip 包含重复路径：${normalizedPath}`,
      );
    }
    seenNames.add(normalizedPath);

    const name = Buffer.from(normalizedPath, "utf8");
    if (name.length > 0xffff) {
      throw new RuntimeDoctorError(
        "INVALID_ZIP_INPUT",
        `zip 文件名过长：${normalizedPath}`,
      );
    }

    const raw = Buffer.from(file.content);
    const compressed = deflateRawSync(raw);
    const useDeflate = compressed.length < raw.length;
    const body = useDeflate ? compressed : raw;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(raw);

    if (offset > 0xffffffff) {
      throw new RuntimeDoctorError(
        "INVALID_ZIP_INPUT",
        "zip 体积超过 4 GiB（非 zip64 上限）。",
      );
    }

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(time, 10);
    localHeader.writeUInt16LE(date, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(body.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(name.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, name, body);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(time, 12);
    centralHeader.writeUInt16LE(date, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(body.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, name);
    offset += localHeader.length + name.length + body.length;
  }

  const central = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, central, end]);
}

/** 校验并规范化 zip 包内相对路径，防范 Zip Slip。 */
function normalizeZipPath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/gu, "/");
  if (
    normalized.trim() === "" ||
    normalized.includes("\0") ||
    normalized.startsWith("/") ||
    normalized.endsWith("/") ||
    /^[A-Za-z]:/u.test(normalized)
  ) {
    throw new RuntimeDoctorError(
      "INVALID_ZIP_INPUT",
      `zip 包含不安全的路径：${rawPath}`,
    );
  }
  const segments = normalized.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    throw new RuntimeDoctorError(
      "INVALID_ZIP_INPUT",
      `zip 包含不安全的路径：${rawPath}`,
    );
  }
  return normalized;
}

/** 生成 UTC DOS 时间与日期（年份安全限制在 1980..2107）。 */
function dosDateTime(now: Date): { time: number; date: number } {
  const safe = Number.isFinite(now.getTime()) ? now : new Date(0);
  const year = Math.min(2107, Math.max(1980, safe.getUTCFullYear()));
  const month = safe.getUTCMonth() + 1;
  const day = safe.getUTCDate();
  const hours = safe.getUTCHours();
  const minutes = safe.getUTCMinutes();
  const seconds = Math.floor(safe.getUTCSeconds() / 2);

  return {
    time: (hours << 11) | (minutes << 5) | seconds,
    date: ((year - 1980) << 9) | (month << 5) | day,
  };
}

/** 建 CRC32 查表。 */
function createCrcTable(): Uint32Array {
  const table = new Uint32Array(256);

  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }

  return table;
}
