# packages —— Kotana Workspace 领域库

`packages/` 存放从 `app/` 核心中抽离出来的独立 TypeScript 领域库（pnpm workspace 包）。它们不作为独立可执行进程运行，而是彼此零依赖地以星型结构被 `app/` 直接引入并装配。

## 领域库清单

| 包名 | 简要介绍 | 运行时依赖与归属 | 详细文档 |
| --- | --- | --- | --- |
| **persistent-memory** | 持久化记忆模型、文件存储、写入队列、主题词/混合语义排序与检索服务 | 零第三方依赖（通用领域包） | [persistent-memory/README.md](persistent-memory/README.md) |
| **companion-presence** | 陪伴型人格配置与主动关心多渠道投递服务 | 零外部依赖（支持注入 `WriteQueue`） | [companion-presence/README.md](companion-presence/README.md) |
| **usage-metering** | 模型调用与派活成本计量、按天 JSONL 落盘、聚合与单价估算 | 零外部依赖（支持注入 `WriteQueue`） | [usage-metering/README.md](usage-metering/README.md) |
| **watch-dispatch** | 目录监听、规则模板、稳定检测、SHA-256 去重与自动派单触发记录 | 零外部依赖（支持注入 `WriteQueue`） | [watch-dispatch/README.md](watch-dispatch/README.md) |
| **data-backup** | 本地数据归档备份（可选加密）、完整性校验、恢复与清理 | 零外部依赖（Kotana 数据目录治理包） | [data-backup/README.md](data-backup/README.md) |
| **runtime-doctor** | 启动自检与脱敏诊断包导出 | 零外部依赖（Kotana 诊断与健康检查包） | [runtime-doctor/README.md](runtime-doctor/README.md) |

## API 暴露与解耦约定

详细规范见 **[工具与领域包 API 暴露规范](../docs/TOOLS_API.md)**：

1. **双导出入口**：
   - `"."`：稳定库入口，导出领域模型、端口、纯函数与用例服务，导入零副作用。
   - `"./adapters"`：文件持久化、渠道或平台适配器入口，仅供 `app/` 装配层引入。
2. **包间零依赖**：6 个领域包彼此不互相依赖；需要跨包共享文件写入串行化时，通过 `WriteQueue` 端口由 `app/` 装配层统一注入 `FileWriteQueue`。
3. **显式传入基础配置**：不读取 `KOTANA_DATA_DIR` 或其他环境变量，`dataDir`、存储与外部回调均由调用方显式传入。
4. **只写给定目录**：所有持久化文件均带 `schemaVersion`，且只写入给定 `dataDir` 之下；损坏数据不静默吞掉。
