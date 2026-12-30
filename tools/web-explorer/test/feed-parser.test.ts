import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isWebExplorerError } from "../src/errors.ts";
import { parseFeedXml } from "../src/extract/feed-parser.ts";

describe("parseFeedXml", () => {
  it("应正确解析 RSS 2.0（含 CDATA、dc:creator、content:encoded 且不被 image.title 干扰）", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
        <channel>
          <title><![CDATA[Kotana 技术周刊]]></title>
          <link>https://example.com/</link>
          <image><title>Logo Title</title><url>https://example.com/logo.png</url></image>
          <item>
            <title>第一期：安全网页读取</title>
            <link>/posts/issue-1</link>
            <guid isPermaLink="false">issue-1</guid>
            <dc:creator>李四</dc:creator>
            <pubDate>Mon, 30 Dec 2026 08:00:00 GMT</pubDate>
            <description><![CDATA[<p>介绍了 <b>SSRF 防护</b> 与正文抽取。</p>]]></description>
          </item>
          <item>
            <title>第二期：订阅解析</title>
            <guid isPermaLink="true">https://example.com/posts/issue-2</guid>
            <content:encoded><![CDATA[<div>详细内容摘要</div>]]></content:encoded>
          </item>
        </channel>
      </rss>
    `;

    const feed = parseFeedXml(xml, "https://example.com/feed.xml");
    assert.equal(feed.feedFormat, "rss");
    assert.equal(feed.feedTitle, "Kotana 技术周刊");
    assert.equal(feed.siteUrl, "https://example.com/");
    assert.equal(feed.items.length, 2);

    const first = feed.items[0];
    assert.ok(first);
    assert.equal(first.id, "issue-1");
    assert.equal(first.title, "第一期：安全网页读取");
    assert.equal(first.url, "https://example.com/posts/issue-1");
    assert.equal(first.author, "李四");
    assert.equal(first.summary, "介绍了 SSRF 防护 与正文抽取。");
    assert.equal(first.publishedAt, "2026-12-30T08:00:00.000Z");

    const second = feed.items[1];
    assert.ok(second);
    assert.equal(second.url, "https://example.com/posts/issue-2");
    assert.equal(second.summary, "详细内容摘要");
  });

  it("应正确解析 Atom 1.0 并优先选择 rel=alternate 链接", () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <title>Example Atom Feed</title>
        <link rel="self" href="https://example.org/atom.xml" />
        <link rel="alternate" href="/home" />
        <entry>
          <id>urn:uuid:entry-1</id>
          <title>Atom 文章</title>
          <link rel="self" href="/api/entry-1" />
          <link rel="alternate" href="/articles/1" />
          <author><name>Alice</name></author>
          <updated>2026-12-29T12:30:00Z</updated>
          <summary type="html">&lt;p&gt;Hello &lt;em&gt;Atom&lt;/em&gt;&lt;/p&gt;</summary>
        </entry>
      </feed>
    `;

    const feed = parseFeedXml(xml, "https://example.org/feeds/atom.xml");
    assert.equal(feed.feedFormat, "atom");
    assert.equal(feed.feedTitle, "Example Atom Feed");
    assert.equal(feed.siteUrl, "https://example.org/home");
    assert.equal(feed.items.length, 1);

    const item = feed.items[0];
    assert.ok(item);
    assert.equal(item.url, "https://example.org/articles/1");
    assert.equal(item.author, "Alice");
    assert.equal(item.publishedAt, "2026-12-29T12:30:00.000Z");
    assert.equal(item.summary, "Hello Atom");
  });

  it("应支持 limit 截断，并对非法 limit 抛 INVALID_CONFIG、非 Feed 文档抛 PARSE_ERROR", () => {
    const rss = `<rss><channel><title>T</title><item><title>1</title></item><item><title>2</title></item></channel></rss>`;
    const limited = parseFeedXml(rss, "https://example.com/rss.xml", { limit: 1 });
    assert.equal(limited.items.length, 1);

    assert.throws(
      () => parseFeedXml(rss, "https://example.com/rss.xml", { limit: 0 }),
      (err: unknown) => isWebExplorerError(err) && err.code === "INVALID_CONFIG",
    );
    assert.throws(
      () => parseFeedXml("<html><body>Not a feed</body></html>", "https://example.com/"),
      (err: unknown) => isWebExplorerError(err) && err.code === "PARSE_ERROR",
    );
    assert.throws(
      () => parseFeedXml("   ", "https://example.com/"),
      (err: unknown) => isWebExplorerError(err) && err.code === "PARSE_ERROR",
    );
  });
});
