using BehaviorCollector.Core.Config;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Logging;

namespace BehaviorCollector.Core.Storage;

/// <summary>
/// 保留期与容量清理：默认 90 天；库超过 2GB 时优先删最旧的 input.move。
/// 遍历 os_events 与 apps 登记的所有应用表；由 <see cref="RetentionService"/> 在自己的连接上执行，
/// 每轮删除/回收都会检查取消，停机时能及时退出。
/// </summary>
public static class RetentionRunner
{
    public static void Run(
        SqliteConnection conn,
        string dbPath,
        CollectorConfig config,
        ILogger? logger = null,
        CancellationToken ct = default)
    {
        var days = config.Storage.RetentionDays;
        var cutoff = DateTimeOffset.UtcNow.AddDays(-days).ToUnixTimeMilliseconds();
        var tables = EventTables.ListEventTables(conn);

        var deleted = DeleteOlderThan(conn, tables, cutoff, ct);
        if (deleted > 0)
        {
            logger?.LogInformation("保留期清理：删除 {Count} 条 {Days} 天以前的事件", deleted, days);
            Vacuum(conn);
        }

        ct.ThrowIfCancellationRequested();
        CheckpointWal(conn);
        var maxBytes = config.Storage.MaxDbSizeMb * 1024L * 1024L;
        if (File.Exists(dbPath) && new FileInfo(dbPath).Length > maxBytes)
        {
            TrimForSize(conn, dbPath, maxBytes, tables, logger, ct);
        }
    }

    private static long DeleteOlderThan(
        SqliteConnection conn,
        IReadOnlyList<string> tables,
        long cutoff,
        CancellationToken ct)
    {
        long total = 0;
        foreach (var table in tables)
        {
            var quoted = AppSchema.Quote(table);
            while (true)
            {
                ct.ThrowIfCancellationRequested();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = $"DELETE FROM {quoted} WHERE id IN " +
                                  $"(SELECT id FROM {quoted} WHERE ts < $cutoff LIMIT 5000);";
                cmd.Parameters.AddWithValue("$cutoff", cutoff);
                var rows = cmd.ExecuteNonQuery();
                total += rows;
                if (rows < 5000)
                {
                    break;
                }
            }
        }

        return total;
    }

    private static void TrimForSize(
        SqliteConnection conn,
        string dbPath,
        long maxBytes,
        IReadOnlyList<string> tables,
        ILogger? logger,
        CancellationToken ct)
    {
        long total = 0;
        for (var i = 0; i < 200; i++)
        {
            ct.ThrowIfCancellationRequested();
            if (new FileInfo(dbPath).Length <= maxBytes)
            {
                break;
            }

            var rows = 0;

            // 优先删最旧的 input.move：每个应用表删除自己最旧的 5000 条。
            foreach (var table in tables)
            {
                using var cmd = conn.CreateCommand();
                var quoted = AppSchema.Quote(table);
                cmd.CommandText = $"DELETE FROM {quoted} WHERE id IN " +
                                  $"(SELECT id FROM {quoted} WHERE kind='input.move' ORDER BY id LIMIT 5000);";
                rows += cmd.ExecuteNonQuery();
            }

            if (rows == 0)
            {
                var oldest = FindTableWithOldestRow(conn, tables);
                if (oldest is not null)
                {
                    using var fallback = conn.CreateCommand();
                    var quoted = AppSchema.Quote(oldest);
                    fallback.CommandText = $"DELETE FROM {quoted} WHERE id IN " +
                                           $"(SELECT id FROM {quoted} ORDER BY id LIMIT 5000);";
                    rows = fallback.ExecuteNonQuery();
                }
            }

            total += rows;
            if (rows == 0)
            {
                break;
            }

            Vacuum(conn);
            CheckpointWal(conn);
        }

        if (total > 0)
        {
            logger?.LogWarning("数据库超过 {MaxMb}MB，已删除最旧事件 {Count} 条", maxBytes / 1024 / 1024, total);
        }
    }

    private static string? FindTableWithOldestRow(SqliteConnection conn, IReadOnlyList<string> tables)
    {
        string? oldestTable = null;
        long oldestTs = long.MaxValue;

        foreach (var table in tables)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = $"SELECT ts FROM {AppSchema.Quote(table)} ORDER BY ts LIMIT 1;";
            var value = cmd.ExecuteScalar();
            if (value is null or DBNull)
            {
                continue;
            }

            var ts = Convert.ToInt64(value);
            if (ts < oldestTs)
            {
                oldestTs = ts;
                oldestTable = table;
            }
        }

        return oldestTable;
    }

    private static void Vacuum(SqliteConnection conn)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "PRAGMA incremental_vacuum(2000);";
        cmd.ExecuteNonQuery();
    }

    private static void CheckpointWal(SqliteConnection conn)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "PRAGMA wal_checkpoint(TRUNCATE);";
        cmd.ExecuteNonQuery();
    }
}
