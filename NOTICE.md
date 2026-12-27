# 第三方许可与署名

本仓库是 Kotana Runtime（下称「本项目」）。**代码许可与随包素材许可是分开的**，
分发、发布或商用前请分别确认。以下内容随本文件长期有效；新增第三方素材时必须同步更新本文件。

---

## 0. 本项目自身

- 本项目自有代码采用 **MIT** 许可，全文见仓库根目录 [LICENSE](LICENSE)。
- 值班台默认 Q 版管家头像（`surfaces/web-console/web/public/personas/kotana-chibi-512.jpg`、`kotana-chibi-192.jpg`）为本项目独立生成的自有头像素材，随本项目按 **MIT** 许可提供，加载失败时自动回退至自绘矢量图。
- MIT **只覆盖本项目自有代码、文档与上述自有生成素材**，不能覆盖随包第三方素材的许可限制，
  尤其是第 1 节的历史大肥鱼立绘（CC BY-NC-SA 4.0，禁止商业化）。
  换句话说：你可以按 MIT 使用代码，但仓库里的第三方 CC BY-NC-SA 立绘不能拿去做商业产品。

---

## 1. 大肥鱼形象（鲸鱼娘）

- **出处**：宠物形象为社区二创的 DeepSeek「大肥鱼」（鲸鱼娘），**非 DeepSeek 官方形象**。
- **原型**：「溟月」出自 B 站 **@上善无形**。
- **DeepSeek 版（女仆鲸鱼娘）设计**：B 站 **@ZipZipPipe**。
- **授权**：**CC BY-NC-SA 4.0**（署名 · 非商业性使用 · 相同方式共享）。
- **声明原文**：

  > 大肥鱼是遵守 CC BY-NC-SA 4.0 协议的形象，不可以以任何形式商业化。
  > 若您非常喜爱该形象，希望其拥有实体，您可以自行定制。

- **对本项目的约束**：
  - 随包立绘 `web-console/web/public/personas/deepseek.png`、`web-console/web/public/personas/deepseek-192.png`
    属于该形象的衍生作品，**只能用于非商业用途**；
  - 不得把包含该立绘的发行包用于售卖、内购、订阅、广告变现等商业用途；
  - 再分发该立绘必须保留署名、注明 CC BY-NC-SA 4.0，并以相同方式共享；
  - 不得声称本项目或该形象是 DeepSeek 官方产品。
- **本项目对素材做的修改**：仅等比缩放（1024 → 512 / 192），未改动画面内容。
- **上游文件**：`YunYueSama/codex-deepseek-pet` 的 `assets/whale/portrait.png`。
  该仓库自行声明的「署名许可」**不能覆盖**底层角色 CC BY-NC-SA 4.0 的限制；
  如与本节冲突，以本节（角色原型的形象授权）为准。

---

## 2. DeepSeek 名称与标志

- 应用图标（`web-console/src-tauri/icons/`、`web-console/web/public/brand/`）与界面配色中的蓝鲸标志，
  图标来源为 <https://github.com/lobehub/lobe-icons>（图标库自身为 MIT 许可），
  所绘对象是 DeepSeek 的品牌标识。
- DeepSeek 的名称与鲸鱼标志是 DeepSeek 的商标。本项目仅在「当前使用 DeepSeek 模型」
  的意义上使用它，**不代表 DeepSeek 官方发行**。
- 若要商业化：先确认商标使用边界，并**替换第 1 节中不可商用的立绘**（或用
  `web-console/web/src/components/whale-avatar.tsx` 的矢量鲸鱼兜底）。

---

## 3. 开源依赖

- Node / 前端依赖的许可见 `app/package.json`、`web-console/package.json` 与根目录 `pnpm-lock.yaml`。
- Rust 依赖的许可见 `web-console/src-tauri/Cargo.toml` 与 `web-console/src-tauri/Cargo.lock`。
- 分发安装包时，请按各自许可附带相应的声明与许可证文本。

---

## 4. Kotana Pet 与上游桌宠素材（aboutme-pets / dsh-pet）

- **自有运行时**：`surfaces/kotana-pet`（纯 Rust + Win32 原生桌宠）自有代码采用 **MIT** 许可。
- **外部素材汇总源**：[hunmer/aboutme-pets](https://github.com/hunmer/aboutme-pets)（仓库代码 MIT，**素材明确禁止商用**）。
  - 本项目**不将** `aboutme-pets` 的角色素材提交进主仓库，仅通过 `surfaces/kotana-pet/scripts/sync-skins.mjs` 按需拉取到被 `.gitignore` 忽略的 `surfaces/kotana-pet/skins-upstream/` 目录。
  - 上游包含多个社区模型娘角色包（如 `dsh` / `dsh1` / `gpt` / `claude` / `gemini` / `qwen` / `glm` / `grok` / `kimi`），底层来源涉及 [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet) 与 [lokicorvus/crosspet](https://github.com/lokicorvus/crosspet) 等，多数角色形象遵循 **CC BY-NC-SA 4.0**（署名 · 非商业性使用 · 相同方式共享）。
  - **对使用与分发的约束**：严禁用于任何商业用途；公开二创或再分发必须保留署名、注明原仓库与许可协议；不得声称是对应模型厂商官方发行；商业化前必须替换或移除全部外部非商用素材。
- **历史引用**：旧版 Electron 桌宠源码参考 [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)（代码 MIT，大肥鱼形象 CC BY-NC-SA 4.0），已由自研纯 Rust + Win32 版替代。

---

## 5. agent-desktop 桌面工具

- **源码**：[vercel-labs/agent-desktop](https://github.com/vercel-labs/agent-desktop)，采用 **Apache-2.0** 许可。
- **随包分发**：仓库内置官方 win-x64 release 二进制 `tools/agent-desktop/agent-desktop-win32-x64.exe`，
  版本、平台与 sha256 锁定在根目录 `agent-desktop.source.json`；便携包逐字节校验后复制到
  `tools/agent-desktop/`，并在同目录写入 `version.json`（版本、平台、sha256）。
- **许可文本**：上游 release 未单独附带 LICENSE 文件；分发时请按 Apache-2.0 保留上游版权与许可声明，
  许可全文见 <https://github.com/vercel-labs/agent-desktop/blob/main/LICENSE>。
- **修改**：本项目不修改 agent-desktop 源码或二进制，只负责复制、版本校验和进程调用。

---

## 6. 维护约定

- 新增任何第三方素材（立绘、音效、动画、字体）时，必须在本文件补一节：
  出处、作者、许可、对素材做的修改。
- 立绘类素材还要在 `web-console/web/public/personas/CREDITS.md` 里登记，并确保页面可加载失败时
  能回退到自绘矢量图。
- 不确定授权时，不要入库；优先使用自绘素材或明确允许商用的资源。
