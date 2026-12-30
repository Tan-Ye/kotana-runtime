# 人格立绘来源与署名

> 完整许可说明见仓库根目录的 [NOTICE.md](../../../../../NOTICE.md)。
> 一句话：**代码许可与素材许可分开，这个立绘只能非商业使用。**

## Kotana 默认 Q 版管家头像（自绘）

- 文件：`kotana-chibi-512.jpg`（512×512）、`kotana-chibi-192.jpg`（192×192）
- 来源：本项目独立生成的 Q 版蓝鲸管家近景头像（非上游 `codex-deepseek-pet` 立绘衍生文件，亦非 DeepSeek 官方发行素材）。
- 许可：随本项目自有资产采用 **MIT** 许可；页面加载失败时自动回退到 `whale-avatar.tsx` 自绘矢量图。
- 用户在主界面上传并保存的自定义头像仅持久化在本机 WebView 本地存储（`<dataDir>/web-console/webview`）中，不随仓库分发。

## 大肥鱼（鲸鱼娘）· DeepSeek（历史立绘存档）

- 文件：`deepseek.png`（512×512）、`deepseek-192.png`（192×192）
- 上游文件：[YunYueSama/codex-deepseek-pet](https://github.com/YunYueSama/codex-deepseek-pet)
  的 `assets/whale/portrait.png`
- 形象出处：社区二创的 DeepSeek「大肥鱼」（鲸鱼娘），**非 DeepSeek 官方形象**
  - 原型「溟月」：B 站 **@上善无形**
  - DeepSeek 版（女仆鲸鱼娘）设计：B 站 **@ZipZipPipe**
- 授权：**CC BY-NC-SA 4.0**（署名 · 非商业性使用 · 相同方式共享）
  - 声明原文：「大肥鱼是遵守 CC BY-NC-SA 4.0 协议的形象，不可以以任何形式商业化。
    若您非常喜爱该形象，希望其拥有实体，您可以自行定制。」
  - 该上游仓库自称的「署名许可 1.0」**不能覆盖**底层角色的限制；
    两者冲突时以 CC BY-NC-SA 4.0 为准。
- 本项目所做的修改：等比缩放为 512×512 与 192×192，保留透明背景，未改动画面内容。
- 使用约束：**不得用于任何商业用途**；再分发需保留署名、注明许可，并以相同方式共享；
  不得声称是 DeepSeek 官方产品。

## 其他 Provider

没有授权立绘的模型由 `web-console/web/src/components/whale-avatar.tsx` 的矢量鲸鱼兜底，配色跟随
`web-console/web/src/lib/persona.ts` 的选择。矢量图由本项目自绘，不受上面几节限制。

## 应用图标

`web-console/src-tauri/icons/` 与 `web-console/web/public/brand/` 里的图标使用 DeepSeek 的蓝鲸标志（蓝底白鲸），
图标源为 [lobehub/lobe-icons](https://github.com/lobehub/lobe-icons)（MIT）。
该标志是 DeepSeek 的商标，这里仅用于标识「当前使用 DeepSeek 模型」，不代表官方发行。
