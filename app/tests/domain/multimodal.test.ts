import { describe, expect, it } from "vitest";
import {
  detectAudioMetadata,
  detectImageMetadata,
  isBodyActionConfirmRequired,
  isSafeHttpUrl,
  isSensitiveFileName,
  validateAuthorizedRootPath,
} from "../../src/domain/multimodal.js";

function makePngBuffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(32);
  // PNG signature
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  // IHDR length + type
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function makeJpegBuffer(width: number, height: number): Buffer {
  const buf = Buffer.alloc(16);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xc0; // SOF0
  buf.writeUInt16BE(11, 4);
  buf[6] = 8;
  buf.writeUInt16BE(height, 7);
  buf.writeUInt16BE(width, 9);
  return buf;
}

function makeWavBuffer(sampleRate: number, channels: number, dataBytes: number): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  const byteRate = sampleRate * channels * 2;
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

describe("multimodal domain (Stage 5.5)", () => {
  it("纯本地解析 PNG / JPEG / WAV 二进制元信息", () => {
    expect(detectImageMetadata(makePngBuffer(640, 480), ".png")).toEqual({
      format: "png",
      width: 640,
      height: 480,
    });
    expect(detectImageMetadata(makeJpegBuffer(1280, 720), ".jpg")).toEqual({
      format: "jpeg",
      width: 1280,
      height: 720,
    });
    expect(detectAudioMetadata(makeWavBuffer(16000, 1, 64000), ".wav")).toEqual({
      format: "wav",
      channels: 1,
      sampleRate: 16000,
      durationSec: 2,
    });
  });

  it("拦截敏感凭据与密钥文件名", () => {
    expect(isSensitiveFileName(".env")).toBe(true);
    expect(isSensitiveFileName("foo/.env.local")).toBe(true);
    expect(isSensitiveFileName("credentials.json")).toBe(true);
    expect(isSensitiveFileName("private.pem")).toBe(true);
    expect(isSensitiveFileName("id_rsa")).toBe(true);
    expect(isSensitiveFileName("api-key-backup.txt")).toBe(true);
    expect(isSensitiveFileName("notes/reading.md")).toBe(false);
  });

  it("拒绝磁盘根目录、系统目录与凭据目录", () => {
    expect(validateAuthorizedRootPath("relative/dir").ok).toBe(false);
    expect(validateAuthorizedRootPath("C:\\").ok).toBe(false);
    expect(validateAuthorizedRootPath("C:\\Windows\\System32").ok).toBe(false);
    expect(validateAuthorizedRootPath("C:\\Program Files\\Test").ok).toBe(false);
    expect(validateAuthorizedRootPath("D:\\repo\\.git").ok).toBe(false);
    expect(validateAuthorizedRootPath("D:\\data\\channels\\qq").ok).toBe(false);
    expect(validateAuthorizedRootPath("D:\\Notes").ok).toBe(true);
  });

  it("区分必须二次确认的动作并仅放行 http/https URL", () => {
    expect(isBodyActionConfirmRequired({ kind: "workspace.list", rootId: "r1" })).toBe(false);
    expect(isBodyActionConfirmRequired({ kind: "workspace.read_text", rootId: "r1", relativePath: "a.md" })).toBe(false);
    expect(isBodyActionConfirmRequired({ kind: "workspace.write_note", rootId: "r1", fileName: "a.md", content: "hi" })).toBe(true);
    expect(isBodyActionConfirmRequired({ kind: "host.open_url", url: "https://example.com" })).toBe(true);
    expect(isBodyActionConfirmRequired({ kind: "host.launch_app", target: "notepad" })).toBe(true);
    expect(isBodyActionConfirmRequired({ kind: "speech.speak", text: "你好" })).toBe(false);

    expect(isSafeHttpUrl("https://example.com/path")).toBe(true);
    expect(isSafeHttpUrl("http://127.0.0.1:8080")).toBe(true);
    expect(isSafeHttpUrl("file:///C:/Windows/win.ini")).toBe(false);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
  });
});
