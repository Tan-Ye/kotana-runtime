using System.Security.Cryptography;
using System.Text;
using Microsoft.Data.Sqlite;

namespace BehaviorCollector.Core.Storage;

/// <summary>表名、kind 分类与事件表清单。</summary>
public static class EventTables
{
    public const string OsTable = "os_events";
    public const string AppsTable = "apps";
    public const string LegacyTable = "events";
    public const string LegacyArchiveTable = "events_v1";
    public const string UnknownApp = "unknown.exe";

    /// <summary>操作系统层面的事件进 os_events；其余（input.* / browser.*）进应用表。</summary>
    public static bool IsOsKind(string kind) =>
        kind.StartsWith("window.", StringComparison.Ordinal) ||
        kind.StartsWith("process.", StringComparison.Ordinal) ||
        kind.StartsWith("idle.", StringComparison.Ordinal) ||
        kind.StartsWith("pause.", StringComparison.Ordinal) ||
        kind.StartsWith("app.", StringComparison.Ordinal);

    /// <summary>身份不明的应用不建表、不落应用事件（用户明确要求）。</summary>
    public static bool IsUnknownApp(string? app) =>
        string.IsNullOrWhiteSpace(app) || string.Equals(app, UnknownApp, StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// OS 事件里绑定具体应用的那几类（前台窗口、进程启停）；身份不明时同样不落库，
    /// 而 idle.* / pause.* / app.* 这类生命周期事件本来就没有应用身份。
    /// </summary>
    public static bool IsAppScopedOsKind(string kind) =>
        kind.StartsWith("window.", StringComparison.Ordinal) ||
        kind.StartsWith("process.", StringComparison.Ordinal);

    public static string AppTableName(string app) => "app_" + Slug(app);

    /// <summary>exe 名 → 表名后缀：小写、非字母数字折叠为下划线、最长 40。</summary>
    public static string Slug(string app)
    {
        var name = app.Trim();
        var slash = name.LastIndexOfAny(['\\', '/']);
        if (slash >= 0)
        {
            name = name[(slash + 1)..];
        }

        var dot = name.LastIndexOf('.');
        if (dot > 0)
        {
            name = name[..dot];
        }

        var sb = new StringBuilder(name.Length);
        foreach (var ch in name.ToLowerInvariant())
        {
            if (char.IsAsciiLetterOrDigit(ch))
            {
                sb.Append(ch);
            }
            else if (sb.Length > 0 && sb[^1] != '_')
            {
                sb.Append('_');
            }
        }

        var slug = sb.ToString().Trim('_');
        if (slug.Length == 0)
        {
            slug = "app";
        }

        return slug.Length <= 40 ? slug : slug[..40].TrimEnd('_');
    }

    /// <summary>表名冲突时追加的短哈希。</summary>
    public static string ShortHash(string app)
    {
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(app));
        return Convert.ToHexString(bytes)[..6].ToLowerInvariant();
    }

    /// <summary>os_events + apps 登记的所有应用表；顺序固定，便于查询与导出稳定排序。</summary>
    /// <remarks>兼容尚未迁移的 v1 库：apps 不存在时退回旧的 events 表。</remarks>
    public static IReadOnlyList<string> ListEventTables(SqliteConnection conn, SqliteTransaction? tx = null)
    {
        var tables = new List<string>();
        var hasOs = TableExists(conn, tx, OsTable);
        if (hasOs)
        {
            tables.Add(OsTable);
        }

        if (!TableExists(conn, tx, AppsTable))
        {
            if (TableExists(conn, tx, LegacyTable))
            {
                tables.Add(LegacyTable);
            }

            return tables;
        }

        var registered = new List<string>();
        using (var cmd = conn.CreateCommand())
        {
            cmd.Transaction = tx;
            cmd.CommandText = "SELECT table_name FROM apps ORDER BY table_name;";
            using var reader = cmd.ExecuteReader();
            while (reader.Read())
            {
                registered.Add(reader.GetString(0));
            }
        }

        foreach (var table in registered)
        {
            if (TableExists(conn, tx, table))
            {
                tables.Add(table);
            }
        }

        return tables;
    }

    /// <summary>导出时需要额外列（eid/tab_id/window_id/transition/spa）的表。</summary>
    public static IReadOnlyDictionary<string, bool> BrowserColumnsByTable(SqliteConnection conn)
    {
        var map = new Dictionary<string, bool>(StringComparer.Ordinal);
        if (!TableExists(conn, null, AppsTable))
        {
            return map;
        }

        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT table_name, collector FROM apps;";
        using var reader = cmd.ExecuteReader();
        while (reader.Read())
        {
            map[reader.GetString(0)] =
                string.Equals(reader.GetString(1), "chrome-extension", StringComparison.Ordinal);
        }

        return map;
    }

    private static bool TableExists(SqliteConnection conn, SqliteTransaction? tx, string name)
    {
        using var cmd = conn.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = "SELECT 1 FROM sqlite_master WHERE type='table' AND name=$name;";
        cmd.Parameters.AddWithValue("$name", name);
        return cmd.ExecuteScalar() is not null;
    }
}
