# launcher

## 项目定位

Kotana 的轻量启动器：纯 Win32 托盘常驻进程，不使用 Tauri / WebView2；负责 Runtime 启停、设置与凭据管理，并向主界面提供本机控制 API。

### 负责

- 单实例托盘：启动、停止、重启 Runtime，打开主界面；
- 读写 `<dataDir>/config.json` 的非敏感设置；
- 把 Provider API Key 写入 Windows 凭据管理器，并在启动 Runtime 时注入；
- 向主界面设置中心提供本机 JSON 控制 API；
- 与打包脚本配合组装便携包；
- 在 production 便携包中管理当前 Windows 用户的开机自启（开发环境不写入 Run 键）。

### 不负责

- 不实现 Runtime 业务逻辑、会话、记忆、派活或任务路由；Runtime 仍是独立进程；
- 不做主界面页面渲染，由 `surfaces/web-console/` 负责；
- 不热重载 Runtime；Provider 设置保存后由启动器自动重启 Runtime 使配置生效；
- 不提供图形安装向导、系统级服务、自动更新、覆盖升级或失败回滚（仅提供全新目录命令行安装脚本，开机自启仅为当前用户 Run 项）；
- 不直接调用兄弟工具。

### 与其他子项目

- 拉起 `app/` 的 `kotana run` 无头 Runtime，并通过 `control.json` 控制主界面；
- `surfaces/web-console/` 的设置中心通过 `launcher_request` 访问本启动器，不直接读写配置或凭据；
- 规格见 [spec.md](spec.md)。

## 便携包完整性门禁

`pnpm pack:portable` 在复制完固定运行文件后生成根目录 `portable-manifest.json`，并在脚本退出前重新读取、校验一次。清单 schema 为 `1`，包含 `product`、`version`、`platform`、`createdAt` 和按 POSIX 相对路径升序排列的 `files`；每个文件记录大小和小写 SHA-256。`data/` 不进入清单，因其包含日志、配置、控制文件等运行时可变数据。

生产环境启动器在拉起 Runtime 前会拒绝以下情况：清单缺失或 JSON 损坏、未知 schema、版本/平台不匹配、路径绝对化或逃逸、符号链接/Windows reparse point、文件缺失、大小变化、SHA-256 不一致或存在未列入清单的固定文件。失败会阻止 Runtime 启动，并把稳定错误码写入启动器最近错误，便于主界面和日志定位。

开发环境没有清单也可以启动；这只适用于检测到 `pnpm-workspace.yaml` 的源码树，不能用于绕过生产便携包校验。清单是防误发布、误损坏的完整性门禁，不替代后续的代码签名、自动更新和升级回滚机制。

可在不启动 Runtime 的情况下检查便携包完整性（development 源码树会报告布局通过但不要求 `portable-manifest.json`；production 便携包必须通过 manifest 校验，否则以非零状态退出）：

```powershell
kotana-launcher.exe --verify
```

## Windows 用户级开机自启

启动器使用 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的 `Kotana` 值，不需要管理员权限。设置中心通过启动器控制面管理；命令行也可以排障或在无主界面时操作：

```powershell
kotana-launcher.exe --autostart status
kotana-launcher.exe --autostart enable
kotana-launcher.exe --autostart disable
```

开启时会把旧的 Kotana 启动器路径迁移到当前 `kotana-launcher.exe`；关闭时只有 Run 值精确指向当前启动器才会删除，发现其它程序占用同名值会拒绝修改，避免误删。设置中心会把这类项标记为冲突，不把它显示成可迁移的旧 Kotana 路径。开发源码树不会写入用户自启项。

## 便携包全新目录安装

打包后的根目录包含 `install-portable.mjs`、`install-kotana.cmd` 和 `portable-manifest.mjs`。安装器只把已经通过完整性清单校验的便携包安装到一个**全新**目录，不会覆盖已有目录，也不会把新包当作升级器使用。

```powershell
install-kotana.cmd D:\Apps\Kotana
install-kotana.cmd D:\Apps\Kotana-v2 --data-from D:\Apps\Kotana-v1
# 也可直接调用：
node install-portable.mjs --source <便携包目录> --target <全新安装目录>
```

安装顺序是固定的：

1. 校验 source 的 `portable-manifest.json`，并拒绝 source、target、dataFrom 互相包含；
2. 在 target 同一父目录创建本次安装专属 staging；staging 创建失败时不删除已有同名目录；
3. 复制 manifest 列出的固定文件，并可选只复制旧安装的 `data/`；旧安装、source 均只读；
4. 拒绝 data 中的符号链接、junction/reparse point、路径逃逸和循环；
5. 对 staging 再次校验 manifest，确认 `portable-manifest.json` 存在后，通过同一父目录的 `rename` 原子落地。

复制、数据迁移、二次校验或 rename 失败会清理本次创建的 staging，并保持 source 与旧安装不变；target 已存在（包括 dangling reparse point）会在安装前拒绝。安装成功后 target 必须包含 `portable-manifest.json`。

这不是自动更新、覆盖升级或回滚机制。当前能力边界：用户级开机自启与全新目录安装已实现；自动更新、签名与信任链、覆盖升级与失败回滚均未实现。

## 构建与验证

```powershell
# Rust 启动器构建与单测
cargo build --manifest-path launcher/Cargo.toml
cargo test --manifest-path launcher/Cargo.toml

# 便携包清单与安装脚本校验
node --check launcher/scripts/install-portable.mjs
node --check launcher/scripts/pack.mjs
node --check launcher/scripts/portable-manifest.mjs
node --test launcher/test/portable-manifest.test.mjs
node --test launcher/test/install-portable.test.mjs

# 仓库根快捷命令
pnpm launcher:test
pnpm pack:portable
```
