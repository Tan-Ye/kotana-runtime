import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  decodeTextBookBuffer,
  parseEpubBuffer,
  parseTextBook,
  sliceBookChunk,
} from "../../../src/adapters/persistence/book-parser.js";

/** 构造最小合法 ZIP 归档用于 EPUB 解析单测（支持 STORE 与 DEFLATE）。 */
function buildZip(
  files: readonly { readonly name: string; readonly content: string; readonly deflate?: boolean }[],
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, "utf8");
    const rawBuf = Buffer.from(file.content, "utf8");
    const method = file.deflate ? 8 : 0;
    const payload = file.deflate ? deflateRawSync(rawBuf) : rawBuf;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt32LE(0, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt32LE(0, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function buildMinimalEpub(): Buffer {
  return buildZip([
    { name: "mimetype", content: "application/epub+zip" },
    {
      name: "META-INF/container.xml",
      content: `<?xml version="1.0"?><container version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    },
    {
      name: "OEBPS/content.opf",
      deflate: true,
      content: `<?xml version="1.0"?><package><metadata><dc:title>夜航船</dc:title><dc:creator>张岱</dc:creator></metadata><manifest><item id="c1" href="chap1.xhtml"/><item id="c2" href="chap2.xhtml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`,
    },
    {
      name: "OEBPS/chap1.xhtml",
      deflate: true,
      content: `<html><head><title>Ignored</title><style>p{color:black}</style></head><body><h1>第一回 天文</h1><p>月如银盘，照见远山与江水。</p><p>舟人静坐，只听风声。</p></body></html>`,
    },
    {
      name: "OEBPS/chap2.xhtml",
      deflate: false,
      content: `<html><body><h2>第二回 地理</h2><p>江南烟雨&ldquo;蒙蒙&rdquo;，旧城石桥依旧。</p></body></html>`,
    },
  ]);
}

describe("book-parser 电子书解析器", () => {
  it("支持 UTF-8 BOM、UTF-16LE 与 GB18030 中文 TXT 无乱码解码", () => {
    const utf8Bom = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from("你好，世界\r\n第二行", "utf8"),
    ]);
    expect(decodeTextBookBuffer(utf8Bom)).toBe("你好，世界\n第二行");

    const utf16Le = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from("文学阅读", "utf16le"),
    ]);
    expect(decodeTextBookBuffer(utf16Le)).toBe("文学阅读");

    // GB18030 编码的 “你好”
    const gbk = Buffer.from([0xc4, 0xe3, 0xba, 0xc3]);
    expect(decodeTextBookBuffer(gbk)).toBe("你好");
  });

  it("识别中文小说章节并在章节边界内优先完整切分", () => {
    const text = [
      "作者：沈从文",
      "",
      "第一章 初见",
      "边城的水很清，撑船的老人每天看人来人往。",
      "",
      "第二章 端午",
      "河面上鼓声阵阵，年轻人们划着龙舟穿过桥洞。",
    ].join("\n");
    const doc = parseTextBook(text, "边城", "txt");
    expect(doc.author).toBe("沈从文");
    expect(doc.chapters.length).toBeGreaterThanOrEqual(2);

    const chunk1 = sliceBookChunk(doc, 0, 120);
    expect(chunk1.text).toContain("边城的水很清");
    expect(chunk1.completed).toBe(true);
    expect(chunk1.totalChapters).toBe(doc.chapters.length);
  });

  it("解析最小合法 EPUB（含 STORE 与 DEFLATE）并正确提取标题、作者与章节", () => {
    const epub = buildMinimalEpub();
    const doc = parseEpubBuffer(epub, "fallback");
    expect(doc.format).toBe("epub");
    expect(doc.title).toBe("夜航船");
    expect(doc.author).toBe("张岱");
    expect(doc.chapters).toHaveLength(2);
    expect(doc.chapters[0]?.title).toBe("第一回 天文");
    expect(doc.chapters[1]?.title).toBe("第二回 地理");
    expect(doc.text).toContain("月如银盘，照见远山与江水。");
    expect(doc.text).toContain("“蒙蒙”");
    expect(doc.text).not.toContain("color:black");
  });

  it("拒绝含路径穿越成员的恶意 ZIP", () => {
    const evilZip = buildZip([
      { name: "../evil.xml", content: "<x/>" },
    ]);
    expect(() => parseEpubBuffer(evilZip, "evil")).toThrow(/越界路径/u);
  });

  it("拒绝非 ZIP 损坏数据", () => {
    expect(() => parseEpubBuffer(Buffer.from("not an epub"), "bad")).toThrow(
      /不是有效的 ZIP\/EPUB/u,
    );
  });

  it("兼容小写 meta-inf/container.xml 并正确校验 EOCD 注释长度", () => {
    const zip = buildZip([
      {
        name: "meta-inf/container.xml",
        content: `<?xml version="1.0"?><container version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`,
      },
      {
        name: "OEBPS/content.opf",
        content: `<?xml version="1.0"?><package><metadata><dc:title>小写容器测试</dc:title></metadata><manifest><item id="c1" href="c1.xhtml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
      },
      {
        name: "OEBPS/c1.xhtml",
        content: `<html><body><h1>第一章</h1><p>内容正常。</p></body></html>`,
      },
    ]);
    // 附加 5 字节 ZIP 注释并更新 EOCD 注释长度字段
    const comment = Buffer.from("hello", "utf8");
    const patched = Buffer.concat([zip, comment]);
    patched.writeUInt16LE(comment.length, zip.length - 2);
    const doc = parseEpubBuffer(patched, "fallback");
    expect(doc.title).toBe("小写容器测试");
    expect(doc.text).toContain("内容正常。");

    // 尾部追加未声明的垃圾字节应拒绝误判
    const trailingGarbage = Buffer.concat([zip, Buffer.from("garbage")]);
    expect(() => parseEpubBuffer(trailingGarbage, "bad")).toThrow(
      /不是有效的 ZIP\/EPUB/u,
    );
  });
});
