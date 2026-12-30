import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isWebExplorerError } from "../src/errors.ts";
import {
  extractHtmlPage,
  extractPlainTextPage,
  truncateCodePointSafe,
} from "../src/extract/html-reader.ts";
import { extractLinksFromHtml } from "../src/extract/link-extractor.ts";
import { assertNotBlockedByGate, detectAccessGate } from "../src/security/gate-detector.ts";

describe("gate-detector", () => {
  it("应识别 Cloudflare 挑战响应头与 Turnstile 页面", () => {
    const headerHit = detectAccessGate({
      statusCode: 403,
      headers: new Headers({ "content-type": "text/html", "cf-mitigated": "challenge" }),
      body: "<html><title>Forbidden</title><body>Access denied</body></html>",
      finalUrl: "https://example.com/",
    });
    assert.equal(headerHit.blocked, true);
    assert.equal(headerHit.kind, "cloudflare_challenge");

    const turnstileHit = detectAccessGate({
      statusCode: 200,
      headers: new Headers({ "content-type": "text/html" }),
      body: '<html><head><title>Just a moment...</title></head><body><div class="cf-turnstile"></div></body></html>',
      finalUrl: "https://example.com/",
    });
    assert.equal(turnstileHit.blocked, true);
    assert.equal(turnstileHit.kind, "cloudflare_challenge");
  });

  it("应识别 CAPTCHA、登录墙、付费墙与 429 频控", () => {
    const captchaHit = detectAccessGate({
      statusCode: 403,
      headers: new Headers({ "content-type": "text/html" }),
      body: '<html><title>Verify you are human</title><body><div class="g-recaptcha"></div></body></html>',
      finalUrl: "https://example.com/check",
    });
    assert.equal(captchaHit.blocked, true);
    assert.equal(captchaHit.kind, "captcha");

    const login401 = detectAccessGate({
      statusCode: 401,
      headers: new Headers({ "content-type": "text/html" }),
      body: "<html><body>Unauthorized</body></html>",
      finalUrl: "https://example.com/private",
    });
    assert.equal(login401.blocked, true);
    assert.equal(login401.kind, "login_wall");

    const loginRedirect = detectAccessGate({
      statusCode: 200,
      headers: new Headers({ "content-type": "text/html" }),
      body: "<html><body>Login form</body></html>",
      requestedUrl: "https://example.com/docs/secret",
      finalUrl: "https://example.com/auth/login?next=/docs/secret",
    });
    assert.equal(loginRedirect.blocked, true);
    assert.equal(loginRedirect.kind, "login_wall");

    const loginForm = detectAccessGate({
      statusCode: 200,
      headers: new Headers({ "content-type": "text/html" }),
      body: '<html><body><form><input type="password" /></form><p>请登录后查看全文内容</p></body></html>',
      finalUrl: "https://example.com/post/1",
    });
    assert.equal(loginForm.blocked, true);
    assert.equal(loginForm.kind, "login_wall");

    const paywall402 = detectAccessGate({
      statusCode: 402,
      headers: new Headers({ "content-type": "text/html" }),
      body: "<html><body>Payment Required</body></html>",
      finalUrl: "https://example.com/paid",
    });
    assert.equal(paywall402.blocked, true);
    assert.equal(paywall402.kind, "paywall");

    const paywallJsonLd = detectAccessGate({
      statusCode: 200,
      headers: new Headers({ "content-type": "text/html" }),
      body: `<html><head><script type="application/ld+json">${JSON.stringify({
        "@type": "NewsArticle",
        isAccessibleForFree: false,
      })}</script></head><body><p>Subscribe to read the full article.</p></body></html>`,
      finalUrl: "https://example.com/news/1",
    });
    assert.equal(paywallJsonLd.blocked, true);
    assert.equal(paywallJsonLd.kind, "paywall");

    assert.throws(
      () =>
        assertNotBlockedByGate({
          statusCode: 429,
          headers: new Headers({ "content-type": "text/plain", "retry-after": "30" }),
          body: "Too many requests",
          finalUrl: "https://example.com/api",
        }),
      (err: unknown) => {
        assert.ok(isWebExplorerError(err));
        assert.equal(err.code, "RATE_LIMITED");
        assert.equal(err.details?.["retryAfter"], "30");
        return true;
      },
    );

    assert.throws(
      () =>
        assertNotBlockedByGate({
          statusCode: 403,
          headers: new Headers({ "content-type": "text/html" }),
          body: '<html><title>Security Check</title><body><div class="h-captcha"></div></body></html>',
          finalUrl: "https://example.com/protected",
        }),
      (err: unknown) => isWebExplorerError(err) && err.code === "BLOCKED_BY_GATE",
    );
  });

  it("长篇正常 HTTP 200 文章讨论 CAPTCHA/Turnstile/paywall 不得误报门禁", () => {
    const longParagraph =
      "Modern web applications often discuss how CAPTCHA, Cloudflare Turnstile, and subscription paywalls work from an architectural perspective. ".repeat(
        20,
      );
    const html = `<!doctype html><html><head><title>Understanding Web Gateways</title></head><body><article><h1>Understanding Web Gateways</h1><p>${longParagraph}</p><pre><code>"isAccessibleForFree": false</code></pre></article></body></html>`;
    const result = detectAccessGate({
      statusCode: 200,
      headers: new Headers({ "content-type": "text/html; charset=utf-8" }),
      body: html,
      finalUrl: "https://example.com/blog/web-gateways",
    });
    assert.equal(result.blocked, false);
  });
});

describe("link-extractor", () => {
  it("应尊重 <base href>、去重 #hash、过滤非 HTTP 链接并支持 sameOriginOnly", () => {
    const html = `
      <!doctype html>
      <html>
        <head><base href="https://example.com/docs/v2/" /></head>
        <body>
          <a href="intro.html#top"></a>
          <a href="intro.html#bottom">Intro Guide</a>
          <a href="https://external.org/ref">External Ref</a>
          <a href="#local-anchor">Skip Anchor</a>
          <a href="javascript:void(0)">Skip JS</a>
          <a href="mailto:test@example.com">Skip Mail</a>
          <a href="/img-link"><img alt="Banner Link" src="/a.png" /></a>
        </body>
      </html>
    `;

    const allLinks = extractLinksFromHtml(html, "https://example.com/docs/index.html");
    assert.deepEqual(allLinks, [
      { href: "https://example.com/docs/v2/intro.html", text: "Intro Guide", sameOrigin: true },
      { href: "https://external.org/ref", text: "External Ref", sameOrigin: false },
      { href: "https://example.com/img-link", text: "Banner Link", sameOrigin: true },
    ]);

    const sameOrigin = extractLinksFromHtml(html, "https://example.com/docs/index.html", {
      sameOriginOnly: true,
    });
    assert.equal(sameOrigin.length, 2);
    assert.ok(sameOrigin.every((item) => item.sameOrigin));
  });
});

describe("html-reader", () => {
  it("应抽取复杂文章的元信息、干净正文、轻量 Markdown 与链接", () => {
    const html = `
      <!doctype html>
      <html lang="zh-CN">
        <head>
          <title>Web Explorer 架构笔记</title>
          <meta property="og:site_name" content="Example Blog" />
          <meta name="description" content="一份关于只读网页提取工具的设计笔记。" />
          <script type="application/ld+json">
            {
              "@context": "https://schema.org",
              "@type": "Article",
              "headline": "Web Explorer 架构笔记",
              "author": { "@type": "Person", "name": "张三" },
              "datePublished": "2026-12-01T10:00:00Z"
            }
          </script>
          <style>.hidden { display: none; }</style>
        </head>
        <body>
          <nav><a href="/home">首页</a><a href="/about">关于</a></nav>
          <aside>侧边栏广告内容</aside>
          <article>
            <h1>Web Explorer 架构笔记</h1>
            <p>我们构建了一个<strong>安全且只读</strong>的网页阅读器，参考了 <a href="/spec">接口规范</a>，同时支持 <em>Markdown</em> 输出。</p>
            <h2>核心特性</h2>
            <ul>
              <li>严格拦截私网地址</li>
              <li>流式控制响应体字节上限</li>
            </ul>
            <blockquote>不尝试绕过任何访问门禁。</blockquote>
            <pre><code class="language-ts">const version = 1;</code></pre>
            <p>更多技术细节请参见 <a href="https://example.org/docs">外部文档</a>，确保离线单元测试可复现且稳定运行。这段正文补充足够的字符长度以便 Readability 稳定识别主内容区域。</p>
            <p>通过将 HTML 转换为结构化纯文本与轻量 Markdown，AI 宿主可以低成本、零视觉模型消耗地阅读文章、文档与技术博客，避免桌面自动化截屏带来的高延迟与不稳定。</p>
          </article>
          <footer>版权所有</footer>
          <script>console.log("ignore me");</script>
        </body>
      </html>
    `;

    const page = extractHtmlPage(html, "https://example.com/posts/arch");
    assert.equal(page.title, "Web Explorer 架构笔记");
    assert.equal(page.byline, "张三");
    assert.equal(page.publishedAt, "2026-12-01T10:00:00Z");
    assert.equal(page.siteName, "Example Blog");
    assert.equal(page.language, "zh-CN");
    assert.equal(page.truncated, false);
    assert.ok(page.text.includes("安全且只读"));
    assert.ok(!page.text.includes("console.log"));
    assert.ok(page.markdown.includes("**安全且只读**"));
    assert.ok(page.markdown.includes("[接口规范](https://example.com/spec)"));
    assert.ok(page.markdown.includes("```ts\nconst version = 1;\n```"));
    assert.ok(page.markdown.includes("> 不尝试绕过任何访问门禁。"));
    assert.ok(page.links.some((l) => l.href === "https://example.com/spec" && l.sameOrigin));
    assert.ok(page.links.some((l) => l.href === "https://example.org/docs" && !l.sameOrigin));
  });

  it("截断应保护 UTF-16 代理对，兜底分支应处理极简 HTML 与纯文本/JSON", () => {
    const emoji = "a😀b";
    const cut = truncateCodePointSafe(emoji, 2);
    assert.equal(cut.truncated, true);
    assert.equal(cut.value, "a");

    const minimal = extractHtmlPage("<html><body><nav>菜单</nav><main><p>极简正文内容</p></main></body></html>", "https://example.com/min");
    assert.ok(minimal.text.includes("极简正文内容"));
    assert.ok(!minimal.text.includes("菜单"));

    const jsonPage = extractPlainTextPage('{"hello":"world"}', "application/json", { maxChars: 100 });
    assert.ok(jsonPage.text.includes('"hello": "world"'));
    assert.ok(jsonPage.markdown.startsWith("```json"));
    assert.deepEqual(jsonPage.links, []);

    assert.throws(
      () => extractHtmlPage("<p>hi</p>", "https://example.com/", { maxChars: 0 }),
      (err: unknown) => isWebExplorerError(err) && err.code === "INVALID_CONFIG",
    );
  });

  it("应保留 <pre> 代码缩进、有序与嵌套列表缩进", () => {
    const html = `
      <!doctype html>
      <html>
        <head><title>Indentation Test</title></head>
        <body>
          <article>
            <h1>Indentation Test</h1>
            <p>下面展示有序列表与带缩进的多行代码块，确保正文有足够长度被正常提取出来。</p>
            <ol>
              <li>第一步准备环境
                <ul>
                  <li>安装 Node.js</li>
                  <li>配置工具</li>
                </ul>
              </li>
              <li>第二步运行验证</li>
            </ol>
            <pre><code class="language-js">function demo() {
  if (true) {
    return 42;
  }
}</code></pre>
            <p>这段补充说明用于验证代码块缩进和列表层级在纯文本与 Markdown 输出中都能保持原有结构而不被压平。</p>
          </article>
        </body>
      </html>
    `;
    const page = extractHtmlPage(html, "https://example.com/indent");
    assert.ok(page.markdown.includes("1. 第一步准备环境\n  - 安装 Node.js\n  - 配置工具\n2. 第二步运行验证"));
    assert.ok(page.text.includes("1. 第一步准备环境\n  - 安装 Node.js\n  - 配置工具\n2. 第二步运行验证"));
    assert.ok(page.markdown.includes("```js\nfunction demo() {\n  if (true) {\n    return 42;\n  }\n}\n```"));
    assert.ok(page.text.includes("function demo() {\n  if (true) {\n    return 42;\n  }\n}"));
  });

  it("应保留单 <pre> 内的多 <code> 块并过滤工具栏与按钮噪音", () => {
    const html = `
      <!doctype html>
      <html>
        <head><title>Node Style Pre</title></head>
        <body>
          <article>
            <h1>Node Style Pre</h1>
            <p>The node:path module provides utilities for working with file and directory paths. It can be accessed using either syntax below in modern Node.js runtimes.</p>
            <pre class="shiki"><input class="js-flavor-toggle" type="checkbox" checked><code class="language-cjs">const path = require('node:path');</code><code class="language-mjs">import path from 'node:path';</code><div class="code-toolbar"><span class="code-language">javascript</span><button class="copy-button">copy</button></div></pre>
            <p>Both CommonJS and ECMAScript module forms should be preserved without leaking toolbar labels or button text into extracted content.</p>
          </article>
        </body>
      </html>
    `;
    const page = extractHtmlPage(html, "https://example.com/node-pre");
    assert.ok(page.markdown.includes("```cjs\nconst path = require('node:path');\n```"));
    assert.ok(page.markdown.includes("```mjs\nimport path from 'node:path';\n```"));
    assert.ok(!page.markdown.includes("javascript"));
    assert.ok(!page.markdown.includes("copy"));
    assert.ok(page.text.includes("const path = require('node:path');"));
    assert.ok(page.text.includes("import path from 'node:path';"));
    assert.ok(!page.text.includes("javascript"));
    assert.ok(!page.text.includes("copy"));
  });

  it("应支持 VitePress 外层 language-* 识别并移除语言角标", () => {
    const html = `
      <!doctype html>
      <html>
        <head><title>VitePress Code</title></head>
        <body>
          <article>
            <h1>示例 <a class="header-anchor" href="#demo">\u200b</a></h1>
            <p>下面是一段 VitePress 风格的代码块，外层 div 携带 language-js 并包含复制按钮和语言角标元素。</p>
            <div class="language-js"><button title="Copy Code" class="copy"></button><span class="lang">js</span><pre><code>import { ref } from 'vue'

const count = ref(0)
function inc() {
  count.value++
}</code></pre></div>
            <p>通过透传外层容器语言标识并移除角标，提取后的 Markdown 代码块应当携带正确的语言标签且正文无孤立语言名。</p>
          </article>
        </body>
      </html>
    `;
    const page = extractHtmlPage(html, "https://example.com/vitepress");
    assert.ok(!page.markdown.includes("\u200b"));
    assert.ok(!page.text.includes("\u200b"));
    assert.ok(page.markdown.includes("```js\nimport { ref } from 'vue'"));
    assert.ok(page.markdown.includes("  count.value++"));
    assert.ok(!/(?:^|\n)js(?:\n|$)/u.test(page.text));
    assert.ok(!/(?:^|\n)js(?:\n|$)/u.test(page.markdown));
  });

  it("应正确解析 HTML5 省略闭合标签表格并避免表头吞并表体", () => {
    const html = `
      <!doctype html>
      <html>
        <head><title>Omitted Tags Table</title></head>
        <body>
          <article>
            <h1>API Reference <a class="mark" href="#api">#</a></h1>
            <details class="changelog"><summary>History</summary><table><thead><tr><th>Version<th>Changes<tbody><tr><td>v6.0.0<td><p>Throw error.</table></details>
            <p>Additional paragraph content ensures Readability selects this article container reliably and preserves the changelog table structure intact.</p>
          </article>
        </body>
      </html>
    `;
    const page = extractHtmlPage(html, "https://example.com/table");
    assert.ok(!page.markdown.includes("API Reference #"));
    assert.ok(!page.markdown.includes("API Reference#"));
    assert.ok(page.markdown.includes("History\n\n| Version | Changes |\n| --- | --- |\n| v6.0.0 | Throw error. |"));
    assert.ok(page.text.includes("History\n\nVersion | Changes\nv6.0.0 | Throw error."));
  });

  it("应正确分隔 <dl>/<dt>/<dd> 块边界并清除锚点符号与零宽字符", () => {
    const html = `
      <!doctype html>
      <html>
        <head><title>Definition List</title></head>
        <body>
          <article>
            <h2>Pure paths <a class="headerlink" href="#pure">¶</a></h2>
            <dl><dt><em>class</em> <code>PurePath</code><a class="headerlink" href="#purepath">¶</a></dt><dd><p>A generic class that represents the system path flavour and provides pure computational operations without performing filesystem I/O.</p></dd></dl>
            <p>More documentation follows to ensure the article body contains plenty of meaningful text for extraction.</p>
          </article>
        </body>
      </html>
    `;
    const page = extractHtmlPage(html, "https://example.com/dl");
    assert.ok(page.markdown.includes("## Pure paths"));
    assert.ok(!page.markdown.includes("¶"));
    assert.ok(page.markdown.includes("*class* `PurePath`\n\nA generic class"));
    assert.ok(page.text.includes("class PurePath\n\nA generic class"));
  });

  it("og:title 仅为站点名且 <title> 含更具体章节前缀时应优先采用 <title>", () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>简介 | Vue.js</title>
          <meta property="og:title" content="Vue.js" />
        </head>
        <body>
          <main><p>Vue 是一款用于构建用户界面的渐进式 JavaScript 框架。</p></main>
        </body>
      </html>
    `;
    const page = extractHtmlPage(html, "https://cn.vuejs.org/guide/introduction");
    assert.equal(page.title, "简介 | Vue.js");
  });

  it("纯文本列表项行内标点前不应出现多余空格且多段落不粘连", () => {
    const html = `
      <!doctype html>
      <html>
        <head><title>List Punctuation</title></head>
        <body>
          <article>
            <h1>List Punctuation</h1>
            <ul>
              <li>an object such as <code>URL</code>, or a <code>Request</code>.</li>
              <li><p>First paragraph.</p><p>Second paragraph.</p></li>
            </ul>
            <p>Trailing paragraph ensures reliable extraction of the list above.</p>
          </article>
        </body>
      </html>
    `;
    const page = extractHtmlPage(html, "https://example.com/list-punct");
    assert.ok(page.text.includes("- an object such as URL, or a Request."));
    assert.ok(!page.text.includes("URL ,"));
    assert.ok(page.text.includes("- First paragraph. Second paragraph."));
  });

  it("<pre> 内含三重反引号时应自动升级围栏避免破坏 Markdown", () => {
    const html = `
      <!doctype html>
      <html>
        <head><title>Fence Escape</title></head>
        <body>
          <article>
            <h1>Fence Escape</h1>
            <p>Below is a Markdown example containing triple backticks inside a pre code block.</p>
            <pre><code class="language-markdown">\`\`\`js
const x = 1;
\`\`\`</code></pre>
            <p>The outer fence must be longer than the inner backtick run so Markdown remains valid.</p>
          </article>
        </body>
      </html>
    `;
    const page = extractHtmlPage(html, "https://example.com/fence");
    assert.ok(page.markdown.includes("````markdown\n```js\nconst x = 1;\n```\n````"));
  });

  it("外层语言容器下非直接子 <pre> 时不应误删正文中的 span.lang", () => {
    const html = `
      <!doctype html>
      <html>
        <head><title>Scoped Span Lang</title></head>
        <body>
          <article>
            <h1>Scoped Span Lang</h1>
            <div class="language-en">
              <p>Written in <span class="lang">English</span> for readers.</p>
              <section><pre><code>console.log("ok");</code></pre></section>
            </div>
            <p>Only direct code-block containers should strip direct span.lang badges.</p>
          </article>
        </body>
      </html>
    `;
    const page = extractHtmlPage(html, "https://example.com/scoped-lang");
    assert.ok(page.text.includes("Written in English for readers."));
    assert.ok(page.markdown.includes("Written in English for readers."));
  });
});
