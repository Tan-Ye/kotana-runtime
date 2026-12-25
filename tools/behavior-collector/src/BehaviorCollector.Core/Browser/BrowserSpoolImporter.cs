using BehaviorCollector.Core.Models;
using BehaviorCollector.Core.Privacy;
using BehaviorCollector.Core.Storage;
using Microsoft.Extensions.Logging;

namespace BehaviorCollector.Core.Browser;

/// <summary>
/// 主程序未运行时，Native Host 把浏览器事件写进 browser-spool.jsonl；
/// 主程序启动时先把缓冲写入 DB，成功后再删除文件。
/// </summary>
public static class BrowserSpoolImporter
{
    public static int Import(
        string dbPath,
        string spoolPath,
        int? session,
        ILogger? logger = null,
        ExclusionMatcher? exclusionMatcher = null)
    {
        var totalWritten = 0;

        // 1. 先按时间顺序回收历史轮转文件（.old）与上次失败遗留的 .importing 文件。
        var rotatedPath = spoolPath + ".old";
        if (File.Exists(rotatedPath))
        {
            totalWritten += ImportSingleFile(dbPath, rotatedPath, session, logger, exclusionMatcher);
        }

        var importing = spoolPath + ".importing";
        if (File.Exists(importing))
        {
            totalWritten += ImportSingleFile(dbPath, importing, session, logger, exclusionMatcher);
        }

        // 2. 若 .importing 已清空且主 spool 存在，再将其原子移至 .importing 后导入。
        if (!File.Exists(spoolPath) || File.Exists(importing))
        {
            return totalWritten;
        }

        try
        {
            File.Move(spoolPath, importing, overwrite: false);
        }
        catch (IOException ex)
        {
            logger?.LogWarning(ex, "浏览器缓冲暂不可读，下次启动再导入");
            return totalWritten;
        }

        totalWritten += ImportSingleFile(dbPath, importing, session, logger, exclusionMatcher);
        return totalWritten;
    }

    private static int ImportSingleFile(
        string dbPath,
        string filePath,
        int? session,
        ILogger? logger,
        ExclusionMatcher? exclusionMatcher)
    {
        var events = new List<EventRecord>();
        var written = 0;
        try
        {
            foreach (var line in File.ReadLines(filePath))
            {
                if (string.IsNullOrWhiteSpace(line))
                {
                    continue;
                }

                var record = BrowserEventMapper.Map(line, session);
                if (record is not null &&
                    (exclusionMatcher is null ||
                     (!exclusionMatcher.IsExcluded(record.App, record.Title) &&
                      !exclusionMatcher.IsExcluded(null, record.Url))))
                {
                    events.Add(record);
                }
            }

            if (events.Count > 0)
            {
                using var conn = Database.CreateConnection(dbPath);
                written = new EventStore().InsertBatch(conn, events);
            }

            File.Delete(filePath);
            logger?.LogInformation("浏览器缓冲导入完成（{File}）：{Count} 条", Path.GetFileName(filePath), written);
            return written;
        }
        catch (Exception ex)
        {
            // 导入失败时不覆盖主 spool 文件（Native Host 可能已写入新事件），保留原文件供下次重试。
            logger?.LogWarning(ex, "浏览器缓冲导入失败，保留原文件供下次重试：{File}", Path.GetFileName(filePath));
            return 0;
        }
    }
}
