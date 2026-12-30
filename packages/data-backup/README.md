# data-backup

> 相关规范：[工具与领域包 API 暴露规范](../../docs/TOOLS_API.md)

## 项目定位

从 `kotana-runtime` 抽出的独立 TypeScript 包，负责「本地数据迁移与清理」：

- 备份：把会话、长期记忆、审批审计、派活记录、用量明细、首次引导与设置导出成单个 JSON 归档，可选口令加密。
- 校验：归档带格式标识、结构版本、数据版本、生成时间、文件清单与 SHA-256 校验和。
- 恢复：先解密并校验完整性与版本兼容性，再自动备份现有数据，最后按「合并 / 覆盖」写入。
- 清除：预览会删除的内容，要求二次确认后才真正删除。

不负责：

- 不读取 `KOTANA_DATA_DIR`，不决定数据目录；`dataDir` 与端口必须由调用方显式传入。
- 不依赖 `app/`、CLI、Tauri 或主界面；运行时只用 Node 内置模块。
- 不启动 Runtime、不调度任务、不接触模型 Provider。

与 `app/` 的关系：

- `app/` 通过 workspace 依赖引用本包，只负责装配：传入数据目录，构造文件适配器，把服务挂到 `RuntimeComponents`。
- CLI 的 `/backup`、`/restore`、`/clear` 与主界面「数据与备份」页都调用同一套用例。
- 归档格式与校验逻辑只在本包实现，`app/` 不复制一份。
- 本包属于 **Kotana 数据目录治理包**：`src/domain/entries.ts` 维护 `<dataDir>` 下的权威条目清单；后续 Kotana 新增持久化子目录时须同步登记，避免备份或清理遗漏。

## 目录结构

```text
src/
  domain/
    archive.ts     归档结构、版本常量、校验和与完整性校验
    entries.ts     可备份 / 可清除的数据条目表与凭据路径规则
  ports/
    archive-store.ts   归档读写端口
    data-directory.ts  数据目录访问端口
  application/
    backup-service.ts  备份、检查、恢复、清除用例
  adapters/
    file-archive-store.ts    JSON 归档文件存储（先写临时文件再重命名）
    file-data-directory.ts   限制在数据目录内的文件系统访问
  index.ts       稳定入口（领域 / 端口 / 用例，无副作用）
  adapters.ts    适配器入口（仅供宿主装配）
tests/           备份、恢复、冲突、凭据排除与清除测试
```

依赖方向：

```text
adapters → ports/domain
application → ports/domain
```

领域层不依赖文件系统、CLI 或界面；文件读写都实现端口。

## 归档格式

归档是单个 UTF-8 JSON 文件，默认写到 `<dataDir>/backups/`，也可以由调用方指定任意可写路径。

```json
{
  "format": "kotana-backup",
  "schemaVersion": 1,
  "encrypted": false,
  "dataSchemaVersion": 1,
  "appVersion": "0.1.0",
  "createdAt": "2026-12-09T10:00:00.000Z",
  "files": [
    { "path": "sessions/s1.json", "size": 123, "sha256": "…" }
  ],
  "entries": [
    { "path": "sessions/s1.json", "encoding": "base64", "content": "…" }
  ],
  "excluded": [
    { "path": "agents/credentials.json", "reason": "包含凭据的路径，整体排除。" }
  ],
  "skipped": [
    { "path": "logs", "reason": "运行日志包含对话上下文片段，不进入迁移归档；清除时会删除。" }
  ],
  "checksum": "…"
}
```

- `files` 是清单，记录相对路径、字节数与单文件 SHA-256；`entries` 是 base64 内容。
- `checksum` 只对「排序后的 `路径:单文件 SHA-256`」再做一次 SHA-256，清单重排不会改变结果。
- `excluded` 记录被整体排除的文件与原因；`skipped` 记录不属于归档的数据项与原因。
- 归档不写入 `backups/` 自身，避免自我嵌套。
- 旧归档可能没有 `encrypted` 字段，一律按未加密处理。

### 加密归档

传入口令时，归档整体被加密后落盘，外层结构如下：

```json
{
  "format": "kotana-backup",
  "schemaVersion": 2,
  "encrypted": true,
  "encryption": {
    "algorithm": "aes-256-gcm",
    "kdf": "scrypt",
    "kdfParams": { "N": 32768, "r": 8, "p": 1, "keyLength": 32 },
    "salt": "<base64 随机 16 字节>",
    "iv": "<base64 随机 12 字节>",
    "authTag": "<base64 16 字节 GCM 认证标签>"
  },
  "ciphertext": "<base64 密文>"
}
```

- 密钥：scrypt 口令派生，参数与随机 salt 写入归档头；salt 每次生成都不同。
- 加密：AES-256-GCM，随机 12 字节 IV；认证标签随归档保存。
- 归档头（算法、参数、salt、IV）作为 AAD 参与认证，改动任何一项都会导致认证失败。
- 明文是完整的普通归档 JSON；解密后再做结构与校验和校验。
- 口令不写入归档、日志、审计或任何配置文件；错误文案不回显口令。
- 口令错误、认证失败或归档被篡改统一报 `decryption-failed`；缺少口令报 `password-required`。
- 恢复加密归档时，解密与校验全部通过后才开始自动备份和写入，失败不会产生任何本地文件。

### 凭据处理

- 路径命中 `credentials.json` 的文件整体排除。
- 文本内容命中 `"apiKey"`、`"appSecret"`、`"token"`、`"password"` 等 JSON 字段，或 `API_KEY=…`、`token: …` 形式时，整个文件排除并写入 `excluded`。
- `channels/qq/credentials.json`、`launcher/` 等凭据或控制文件既不备份也不参与恢复。

## 恢复流程

1. 读取归档：明文归档直接进入下一步；加密归档必须提供口令并先解密。
2. 检查 `format`、`schemaVersion`、`dataSchemaVersion`。
3. 校验清单与内容一一对应，重新计算单文件 SHA-256、大小与整体校验和。
4. 口令缺失、口令错误、认证失败、格式 / 版本 / 校验失败都直接拒绝，不写入任何本地文件，并给出可读原因。
5. 列出与本地同名的条目作为冲突。
6. 有冲突且未选择策略时抛 `BackupError("conflict")`，由用户选择 `merge` 或 `overwrite`。
7. 写入前先自动备份现有可备份数据到 `<dataDir>/backups/pre-restore-<时间>.json`（注意：该自动保护备份始终以明文落盘，使用加密归档恢复后若对明文敏感可按需自行清理）。
8. 按策略写入并返回 `restored`、`merged`、`skipped`、`autoBackupPath` 与 `encrypted`。

合并语义：

- `.jsonl` 文件只追加本地不存在的行，已有的行不重复。
- 其它普通文件在合并模式下保留本地版本，并记入 `skipped`。
- 覆盖模式直接用归档内容替换。

## 清除本地数据

- `previewClear()` 只统计，不删除；返回每个可清除条目的存在状态、文件数与字节数，以及明确保留的条目和原因。
- `clearLocalData({ confirmation: "DELETE" })` 必须收到精确的 `DELETE` 才执行。
- 清除范围包含会话、记忆、审批、派活、用量、引导与设置、日志、截图、QQ 凭据。清理执行权交由用户在主界面触发，宿主层应在 JSONL 日志条数或磁盘占用超过阈值时主动通知用户建议清理。
- 明确保留：`backups/`、`collector/`、`pet/`、`agent-desktop/`、`web-console/`、`launcher/`；这些由工具自己管理，或需要留给重装后恢复。

## 公开 API

`data-backup`（稳定入口）：

| 分类 | 导出 |
| --- | --- |
| 归档 | `BACKUP_FORMAT`、`ARCHIVE_SCHEMA_VERSION`、`KOTANA_DATA_SCHEMA_VERSION`、版本上下界、`BackupArchive`、`BackupArchiveFile`、`BackupArchiveEntry`、`BackupExclusion` |
| 校验 | `sha256Hex`、`computeArchiveChecksum`、`isBackupArchive`、`assertArchiveCompatible`、`assertArchiveIntegrity`、`assertArchiveValid`、`BackupError` |
| 加密 | `ENCRYPTED_ARCHIVE_SCHEMA_VERSION`、`ENCRYPTION_ALGORITHM`、`ENCRYPTION_KDF`、`DEFAULT_SCRYPT_PARAMS`、`encryptArchive`、`decryptArchive`、`isEncryptedBackupArchive` |
| 条目 | `DATA_ENTRIES`、`BACKUP_ENTRIES`、`CLEAR_ENTRIES`、`BACKUP_SKIPPED_ENTRIES`、`isCredentialPath` |
| 端口 | `ArchiveStore`、`DataDirectory`、`DataFileEntry` |
| 用例 | `BackupService`、`DELETE_CONFIRMATION`、`BackupResult`、`BackupInspection`、`RestoreResult`、`ClearPreview`、`ClearResult` |

`data-backup/adapters`（仅供装配层使用）：

| 分类 | 导出 |
| --- | --- |
| 文件存储 | `FileArchiveStore` |
| 数据目录 | `FileDataDirectory` |

## 用法

```ts
import { BackupService } from "data-backup";
import { FileArchiveStore, FileDataDirectory } from "data-backup/adapters";

const service = new BackupService({
  dataDir,
  archiveStore: new FileArchiveStore(),
  dataDirectory: new FileDataDirectory({ dataDir }),
  appVersion: "0.1.0",
});

const backup = await service.createBackup({
  outputPath: "D:/kotana-backup.json",
});

// 可选：用口令加密
const encrypted = await service.createBackup({
  outputPath: "D:/kotana-backup-encrypted.json",
  passphrase: "用户口令",
});

const inspection = await service.inspectBackup({
  archivePath: encrypted.archivePath,
  passphrase: "用户口令",
});

if (inspection.compatible && inspection.conflicts.length > 0) {
  // 由用户选择 merge 或 overwrite
}

const restored = await service.restoreBackup({
  archivePath: encrypted.archivePath,
  strategy: "overwrite",
  passphrase: "用户口令",
});

const preview = await service.previewClear();
const cleared = await service.clearLocalData({ confirmation: "DELETE" });
```

## 开发

```bash
pnpm install
pnpm --filter data-backup typecheck
pnpm --filter data-backup test
pnpm --filter data-backup build
```

要求 Node.js >= 22。

## 测试覆盖

- `tests/application/backup-service.test.ts`
  - 备份：清单、校验和、生成时间、跳过项说明。
  - 凭据：凭据路径与内容命中凭据字段都被整体排除，归档文本不包含密钥。
  - 恢复：往返一致、缺文件拒绝、校验和被篡改拒绝且不覆盖本地、版本不兼容拒绝。
  - 恢复前自动备份、冲突需策略、合并只追加 JSONL、覆盖按归档写入。
  - 加密：正确口令往返、缺口令、错误口令、篡改密文、篡改归档头、旧明文归档兼容。
  - 加密归档、检查结果与错误文案都不包含口令；失败恢复不产生任何本地文件。
  - 清除：预览、必须输入 `DELETE`、删除可清除项并保留工具数据。

## 许可

自有代码 MIT。
