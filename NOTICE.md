# 第三方许可与署名

本仓库是 Kotana Runtime（下称「本项目」）。**代码许可与随包素材许可是分开的**，
分发、发布或商用前请分别确认。以下内容随本文件长期有效；新增第三方素材时必须同步更新本文件。

---

## 0. 本项目自身

- 本项目自有代码采用 **MIT** 许可，全文见仓库根目录 [LICENSE](LICENSE)。
- MIT **只覆盖本项目自有代码与文档**，不能覆盖随包第三方素材的许可限制，
  尤其是第 2 节的大肥鱼形象（CC BY-NC-SA 4.0，禁止商业化）。
  换句话说：你可以按 MIT 使用代码，但仓库里的立绘不能拿去做商业产品。

---

## 1. dsh-pet（可选的外部桌宠程序）

- 项目地址：<https://github.com/PC2005-cloud/dsh-pet>
- **代码许可：MIT**
- **素材（动画 / 提示词 / 源视频）**：允许开源使用，具体授权跟随角色原型的形象授权（见第 2 节）。
- **二创约定**：基于该项目的衍生 / 改版 / 换皮作品，在 GitHub 仓库、产品官网等公开渠道上
  **必须附上原作者 GitHub 地址**：<https://github.com/PC2005-cloud/dsh-pet>。
- 与本项目的关系：
  - **桌面安装包随包分发** dsh-pet 的独立版原样目录（`dsh-pet-0.4.9-win-x64/`，见
    `src-tauri/tauri.conf.json` 的 `bundle.resources`）。分发的是其官方发布包，本项目**未修改**其代码与素材，
    包内的 `LICENSE.electron.txt` 与 `LICENSES.chromium.html`（Electron / Chromium 的许可文本）随目录一起保留。
  - Kotana 不链接、不调用其内部代码，只通过它自己的渲染页调用本地接口（`/dsh-pet-7340`）；蓝色应用形态的写接口需要令牌，令牌由 dsh-pet 自己注入页面，Kotana 不保存。
  - 首次启动时 Kotana 会把 `resources/app.asar` 解包成 `resources/app`（并把原包改名为 `app.asar.bak-kotana`），只是为了绕过 Electron 读 asar 内文件失败的问题，不改任何代码或素材内容。
  - 若你自行分发 dsh-pet 本体（例如把安装包再打包分发），同样须遵守其 MIT 许可与上述二创约定；
    不想随包分发，删掉 `bundle.resources` 里那条 `../dsh-pet-0.4.9-win-x64` 即可。

---

## 2. 大肥鱼形象（鲸鱼娘）

- **出处**：宠物形象为社区二创的 DeepSeek「大肥鱼」（鲸鱼娘），**非 DeepSeek 官方形象**。
- **原型**：「溟月」出自 B 站 **@上善无形**。
- **DeepSeek 版（女仆鲸鱼娘）设计**：B 站 **@ZipZipPipe**。
- **授权**：**CC BY-NC-SA 4.0**（署名 · 非商业性使用 · 相同方式共享）。
- **声明原文**：

  > 大肥鱼是遵守 CC BY-NC-SA 4.0 协议的形象，不可以以任何形式商业化。
  > 若您非常喜爱该形象，希望其拥有实体，您可以自行定制。

- **对本项目的约束**：
  - 随包立绘 `web/public/personas/deepseek.png`、`web/public/personas/deepseek-192.png`
    属于该形象的衍生作品，**只能用于非商业用途**；
  - 不得把包含该立绘的发行包用于售卖、内购、订阅、广告变现等商业用途；
  - 再分发该立绘必须保留署名、注明 CC BY-NC-SA 4.0，并以相同方式共享；
  - 不得声称本项目或该形象是 DeepSeek 官方产品。
- **本项目对素材做的修改**：仅等比缩放（1024 → 512 / 192），未改动画面内容。
- **上游文件**：`YunYueSama/codex-deepseek-pet` 的 `assets/whale/portrait.png`。
  该仓库自行声明的「署名许可」**不能覆盖**底层角色 CC BY-NC-SA 4.0 的限制；
  如与本节冲突，以本节（角色原型的形象授权）为准。

---

## 3. DeepSeek 名称与标志

- 应用图标（`src-tauri/icons/`、`web/public/brand/`）与界面配色中的蓝鲸标志，
  图标来源为 <https://github.com/lobehub/lobe-icons>（图标库自身为 MIT 许可），
  所绘对象是 DeepSeek 的品牌标识。
- DeepSeek 的名称与鲸鱼标志是 DeepSeek 的商标。本项目仅在「当前使用 DeepSeek 模型」
  的意义上使用它，**不代表 DeepSeek 官方发行**。
- 若要商业化：先确认商标使用边界，并**替换第 2 节中不可商用的立绘**（或用
  `web/src/components/whale-avatar.tsx` 的矢量鲸鱼兜底）。

---

## 4. 开源依赖

- Node / 前端依赖的许可见 `package.json` 与 `pnpm-lock.yaml`。
- Rust 依赖的许可见 `src-tauri/Cargo.toml` 与 `src-tauri/Cargo.lock`。
- 分发安装包时，请按各自许可附带相应的声明与许可证文本。

---

## 5. 维护约定

- 新增任何第三方素材（立绘、音效、动画、字体）时，必须在本文件补一节：
  出处、作者、许可、对素材做的修改。
- 立绘类素材还要在 `web/public/personas/CREDITS.md` 里登记，并确保页面可加载失败时
  能回退到自绘矢量图。
- 不确定授权时，不要入库；优先使用自绘素材或明确允许商用的资源。
