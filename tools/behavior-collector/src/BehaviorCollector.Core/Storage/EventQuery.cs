using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace BehaviorCollector.Core.Storage;

public sealed record StatusSnapshot(
    int TodayTotal,
    IReadOnlyDictionary<string, int> TodayByKind,
    long TotalEvents,
    DateTimeOffset? LastEventAt,
    long DbSizeBytes,
    bool Paused);

public sealed record EventStats(
    long Total,
    long? MinTs,
    long? MaxTs,
    IReadOnlyList<(string Kind, long Count)> Kinds);

/// <summary>只读查询：status 与 export。跨 os_events 与 apps 登记的应用表汇总。</summary>
public static class EventQuery
{
    public static StatusSnapshot QueryStatus(string dbPath, DateTimeOffset? now = null)
    {
        var todayStart = (now ?? DateTimeOffset.Now).LocalDateTime.Date;
        var fromMs = new DateTimeOffset(todayStart, TimeZoneInfo.Local.GetUtcOffset(todayStart))
            .ToUnixTimeMilliseconds();

        if (!File.Exists(dbPath))
        {
            return new StatusSnapshot(0, new Dictionary<string, int>(), 0, null, 0, false);
        }

        using var conn = Database.CreateConnection(dbPath, readOnly: true);
        var tables = EventTables.ListEventTables(conn);
        var byKind = new Dictionary<string, int>();
        var todayTotal = 0;

        foreach (var table in tables)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = $"SELECT kind, COUNT(*) FROM {AppSchema.Quote(table)} WHERE ts >= $from GROUP BY kind;";
            cmd.Parameters.AddWithValue("$from", fromMs);
            using var reader = cmd.ExecuteReader();
            while (reader.Read())
            {
                var kind = reader.GetString(0);
                var count = reader.GetInt32(1);
                byKind[kind] = byKind.GetValueOrDefault(kind) + count;
                todayTotal += count;
            }
        }

        long total = 0;
        foreach (var table in tables)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = $"SELECT COUNT(*) FROM {AppSchema.Quote(table)};";
            total += Convert.ToInt64(cmd.ExecuteScalar());
        }

        DateTimeOffset? last = null;
        foreach (var table in tables)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = $"SELECT MAX(ts) FROM {AppSchema.Quote(table)};";
            var value = cmd.ExecuteScalar();
            if (value is not null and not DBNull)
            {
                var ts = DateTimeOffset.FromUnixTimeMilliseconds(Convert.ToInt64(value));
                if (last is null || ts > last)
                {
                    last = ts;
                }
            }
        }

        // 暂停状态：最近一条 pause.start / pause.end 即当前状态（跨进程可查）。
        var paused = false;
        if (tables.Contains(EventTables.OsTable))
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText =
                $"SELECT kind FROM {EventTables.OsTable} WHERE kind IN ('pause.start', 'pause.end') " +
                "ORDER BY ts DESC, id DESC LIMIT 1;";
            var value = cmd.ExecuteScalar();
            paused = value is string kind && string.Equals(kind, "pause.start", StringComparison.Ordinal);
        }

        return new StatusSnapshot(todayTotal, byKind, total, last, new FileInfo(dbPath).Length, paused);
    }

    /// <summary>
    /// 对外查询 [from, to) 的统一事件流。调用方不需要知道 v1/v2 的表结构；
    /// 输出只包含稳定的数据契约，不暴露 table/id/key_plain 等存储细节。
    /// </summary>
    public static long QueryJsonl(
        string dbPath,
        long fromMs,
        long toMs,
        Stream output,
        IReadOnlyCollection<string>? kinds = null,
        string? app = null)
    {
        if (!File.Exists(dbPath) || toMs <= fromMs)
        {
            return 0;
        }

        using var conn = Database.CreateConnection(dbPath, readOnly: true);
        var tables = EventTables.ListEventTables(conn);
        if (tables.Count == 0)
        {
            return 0;
        }

        var where = new List<string> { "ts >= $from", "ts < $to" };
        var kindParameters = new List<string>();
        if (kinds is not null)
        {
            var distinctKinds = kinds
                .Where(static kind => !string.IsNullOrWhiteSpace(kind))
                .Distinct(StringComparer.Ordinal)
                .ToArray();
            for (var i = 0; i < distinctKinds.Length; i++)
            {
                kindParameters.Add("$kind" + i);
            }

            if (kindParameters.Count > 0)
            {
                where.Add($"kind IN ({string.Join(", ", kindParameters)})");
            }
        }

        if (!string.IsNullOrWhiteSpace(app))
        {
            where.Add("app = $app");
        }

        var predicate = string.Join(" AND ", where);
        var selects = tables.Select(table =>
            $"SELECT '{EscapeSqlLiteral(table)}' AS tbl, id, ts, kind, source, pid, hwnd, app, title, url, session, data FROM {AppSchema.Quote(table)} WHERE {predicate}");
        using var cmd = conn.CreateCommand();
        cmd.CommandText = string.Join(" UNION ALL ", selects) + " ORDER BY ts, tbl, id;";
        cmd.Parameters.AddWithValue("$from", fromMs);
        cmd.Parameters.AddWithValue("$to", toMs);
        if (kinds is not null)
        {
            var distinctKinds = kinds
                .Where(static kind => !string.IsNullOrWhiteSpace(kind))
                .Distinct(StringComparer.Ordinal)
                .ToArray();
            for (var i = 0; i < distinctKinds.Length; i++)
            {
                cmd.Parameters.AddWithValue("$kind" + i, distinctKinds[i]);
            }
        }

        if (!string.IsNullOrWhiteSpace(app))
        {
            cmd.Parameters.AddWithValue("$app", app);
        }

        using var reader = cmd.ExecuteReader();
        using var writer = new Utf8JsonWriter(output);
        long count = 0;
        while (reader.Read())
        {
            writer.WriteStartObject();
            writer.WriteNumber("ts", reader.GetInt64(2));
            writer.WriteString("kind", reader.GetString(3));
            writer.WriteString("source", reader.GetString(4));
            WriteNullableNumber(writer, "pid", reader, 5);
            WriteNullableNumber(writer, "hwnd", reader, 6);
            WriteNullableString(writer, "app", reader, 7);
            WriteNullableString(writer, "title", reader, 8);
            WriteNullableString(writer, "url", reader, 9);
            WriteNullableNumber(writer, "session", reader, 10);

            writer.WritePropertyName("data");
            if (reader.IsDBNull(11) || string.IsNullOrWhiteSpace(reader.GetString(11)))
            {
                writer.WriteStartObject();
                writer.WriteEndObject();
            }
            else
            {
                try
                {
                    using var doc = JsonDocument.Parse(reader.GetString(11));
                    if (doc.RootElement.ValueKind == JsonValueKind.Object)
                    {
                        doc.RootElement.WriteTo(writer);
                    }
                    else
                    {
                        writer.WriteStartObject();
                        writer.WriteEndObject();
                    }
                }
                catch (JsonException)
                {
                    writer.WriteStartObject();
                    writer.WriteEndObject();
                }
            }

            writer.WriteEndObject();
            writer.Flush();
            output.WriteByte((byte)'\n');
            writer.Reset(output);
            count++;
        }

        return count;
    }

    /// <summary>返回所有事件的轻量统计，供外部调用方查看数据范围与 kind 分布。</summary>
    public static EventStats QueryStats(string dbPath)
    {
        if (!File.Exists(dbPath))
        {
            return new EventStats(0, null, null, []);
        }

        using var conn = Database.CreateConnection(dbPath, readOnly: true);
        var tables = EventTables.ListEventTables(conn);
        if (tables.Count == 0)
        {
            return new EventStats(0, null, null, []);
        }

        var selects = tables.Select(table => $"SELECT ts, kind FROM {AppSchema.Quote(table)}");
        using var cmd = conn.CreateCommand();
        cmd.CommandText = string.Join(" UNION ALL ", selects) + ";";
        using var reader = cmd.ExecuteReader();
        long total = 0;
        long? minTs = null;
        long? maxTs = null;
        var byKind = new Dictionary<string, long>(StringComparer.Ordinal);
        while (reader.Read())
        {
            var ts = reader.GetInt64(0);
            var kind = reader.GetString(1);
            total++;
            minTs = minTs is null ? ts : Math.Min(minTs.Value, ts);
            maxTs = maxTs is null ? ts : Math.Max(maxTs.Value, ts);
            byKind[kind] = byKind.GetValueOrDefault(kind) + 1;
        }

        return new EventStats(
            total,
            minTs,
            maxTs,
            byKind.OrderByDescending(pair => pair.Value)
                .ThenBy(pair => pair.Key, StringComparer.Ordinal)
                .Select(pair => (pair.Key, pair.Value))
                .ToArray());
    }

    /// <summary>导出 [from, to) 的事件为 JSONL，返回条数。</summary>
    public static long ExportJsonl(string dbPath, long fromMs, long toMs, Stream output)
    {
        if (!File.Exists(dbPath))
        {
            return 0;
        }

        using var conn = Database.CreateConnection(dbPath, readOnly: true);
        var tables = EventTables.ListEventTables(conn);
        if (tables.Count == 0)
        {
            return 0;
        }

        var browserColumns = EventTables.BrowserColumnsByTable(conn);

        var selects = tables.Select(table =>
        {
            var extra = browserColumns.TryGetValue(table, out var hasBrowser) && hasBrowser
                ? "eid, tab_id, window_id, transition, spa"
                : "NULL, NULL, NULL, NULL, NULL";
            return $"""
                SELECT '{EscapeSqlLiteral(table)}' AS tbl, id, ts, kind, source, pid, hwnd, app, title, url, session, data, key_plain, {extra}
                FROM {AppSchema.Quote(table)} WHERE ts >= $from AND ts < $to
                """;
        });

        using var cmd = conn.CreateCommand();
        cmd.CommandText = string.Join(" UNION ALL ", selects) + " ORDER BY ts, tbl, id;";
        cmd.Parameters.AddWithValue("$from", fromMs);
        cmd.Parameters.AddWithValue("$to", toMs);

        using var reader = cmd.ExecuteReader();
        using var writer = new Utf8JsonWriter(output);
        long count = 0;

        while (reader.Read())
        {
            writer.WriteStartObject();
            writer.WriteString("table", reader.GetString(0));
            writer.WriteNumber("id", reader.GetInt64(1));
            var ts = reader.GetInt64(2);
            writer.WriteNumber("ts", ts);
            writer.WriteString("ts_iso", DateTimeOffset.FromUnixTimeMilliseconds(ts).ToLocalTime().ToString("O"));
            writer.WriteString("kind", reader.GetString(3));
            writer.WriteString("source", reader.GetString(4));
            WriteNullableNumber(writer, "pid", reader, 5);
            WriteNullableNumber(writer, "hwnd", reader, 6);
            WriteNullableString(writer, "app", reader, 7);
            WriteNullableString(writer, "title", reader, 8);
            WriteNullableString(writer, "url", reader, 9);
            WriteNullableNumber(writer, "session", reader, 10);

            writer.WritePropertyName("data");
            if (reader.IsDBNull(11) || string.IsNullOrWhiteSpace(reader.GetString(11)))
            {
                writer.WriteNullValue();
            }
            else
            {
                try
                {
                    using var doc = JsonDocument.Parse(reader.GetString(11));
                    doc.RootElement.WriteTo(writer);
                }
                catch (JsonException)
                {
                    writer.WriteNullValue();
                }
            }

            WriteNullableString(writer, "key_plain", reader, 12);

            // 专用采集器（Chrome 扩展）的扩展列，为空时不输出。
            if (!reader.IsDBNull(13))
            {
                writer.WriteString("eid", reader.GetString(13));
            }

            WriteOptionalNumber(writer, "tab_id", reader, 14);
            WriteOptionalNumber(writer, "window_id", reader, 15);
            WriteOptionalString(writer, "transition", reader, 16);
            if (!reader.IsDBNull(17))
            {
                writer.WriteBoolean("spa", reader.GetInt64(17) != 0);
            }

            writer.WriteEndObject();
            writer.Flush();
            output.WriteByte((byte)'\n');
            writer.Reset(output);
            count++;
        }

        return count;
    }

    private static void WriteNullableString(Utf8JsonWriter writer, string name, SqliteDataReader reader, int ordinal)
    {
        if (reader.IsDBNull(ordinal))
        {
            writer.WriteNull(name);
            return;
        }

        writer.WriteString(name, reader.GetString(ordinal));
    }

    private static void WriteNullableNumber(Utf8JsonWriter writer, string name, SqliteDataReader reader, int ordinal)
    {
        if (reader.IsDBNull(ordinal))
        {
            writer.WriteNull(name);
            return;
        }

        writer.WriteNumber(name, reader.GetInt64(ordinal));
    }

    /// <summary>保留旧导出契约：基础字段始终存在，空值写 null。</summary>
    private static void WriteOptionalString(Utf8JsonWriter writer, string name, SqliteDataReader reader, int ordinal)
    {
        if (!reader.IsDBNull(ordinal))
        {
            writer.WriteString(name, reader.GetString(ordinal));
        }
    }

    private static string EscapeSqlLiteral(string value) => value.Replace("'", "''");

    private static void WriteOptionalNumber(Utf8JsonWriter writer, string name, SqliteDataReader reader, int ordinal)
    {
        if (!reader.IsDBNull(ordinal))
        {
            writer.WriteNumber(name, reader.GetInt64(ordinal));
        }
    }
}
