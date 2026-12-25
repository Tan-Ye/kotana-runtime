using System.Text.Json;
using BehaviorCollector.Core.Models;
using Microsoft.Data.Sqlite;

namespace BehaviorCollector.Core.Storage;

/// <summary>
/// 应用事件表的结构定义。默认应用共用 <see cref="GenericAppSchema"/>；
/// 有专用采集方式的应用（如 Chrome 扩展）用自己的 schema，表结构可以随采集字段扩展。
/// 每个应用表的已应用版本记录在 apps.schema_version，升级只影响版本落后的那张表。
/// </summary>
public abstract class AppSchema
{
    /// <summary>apps.collector 记录的值，用于区分数据来自通用钩子还是专用采集器。</summary>
    public abstract string Collector { get; }

    /// <summary>该应用表当前的结构版本。</summary>
    public abstract int Version { get; }

    public abstract string CreateTableSql(string table);

    public abstract string InsertSql(string table);

    public abstract void AddParameters(SqliteCommand cmd);

    public abstract void Bind(SqliteCommand cmd, EventRecord e);

    /// <summary>把旧版本的这张表升级到 <see cref="Version"/>；由调用方在事务内执行。</summary>
    public virtual void Migrate(SqliteConnection conn, string table, int fromVersion)
    {
    }

    public static string Quote(string identifier) => "\"" + identifier.Replace("\"", "\"\"") + "\"";

    protected const string BaseColumns =
        "id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, kind TEXT NOT NULL, " +
        "source TEXT NOT NULL, pid INTEGER, hwnd INTEGER, app TEXT, title TEXT, url TEXT, " +
        "session INTEGER, data TEXT, key_plain TEXT";

    protected const string BaseInsertColumns =
        "ts, kind, source, pid, hwnd, app, title, url, session, data, key_plain";

    protected const string BaseInsertValues =
        "$ts, $kind, $source, $pid, $hwnd, $app, $title, $url, $session, $data, $key_plain";

    protected static void AddBaseParameters(SqliteCommand cmd)
    {
        cmd.Parameters.Add("$ts", SqliteType.Integer);
        cmd.Parameters.Add("$kind", SqliteType.Text);
        cmd.Parameters.Add("$source", SqliteType.Text);
        cmd.Parameters.Add("$pid", SqliteType.Integer);
        cmd.Parameters.Add("$hwnd", SqliteType.Integer);
        cmd.Parameters.Add("$app", SqliteType.Text);
        cmd.Parameters.Add("$title", SqliteType.Text);
        cmd.Parameters.Add("$url", SqliteType.Text);
        cmd.Parameters.Add("$session", SqliteType.Integer);
        cmd.Parameters.Add("$data", SqliteType.Text);
        cmd.Parameters.Add("$key_plain", SqliteType.Text);
    }

    protected static void BindBase(SqliteCommand cmd, EventRecord e)
    {
        cmd.Parameters["$ts"].Value = e.Ts;
        cmd.Parameters["$kind"].Value = e.Kind;
        cmd.Parameters["$source"].Value = e.Source;
        cmd.Parameters["$pid"].Value = (object?)e.Pid ?? DBNull.Value;
        cmd.Parameters["$hwnd"].Value = (object?)e.Hwnd ?? DBNull.Value;
        cmd.Parameters["$app"].Value = (object?)e.App ?? DBNull.Value;
        cmd.Parameters["$title"].Value = (object?)e.Title ?? DBNull.Value;
        cmd.Parameters["$url"].Value = (object?)e.Url ?? DBNull.Value;
        cmd.Parameters["$session"].Value = (object?)e.Session ?? DBNull.Value;
        cmd.Parameters["$data"].Value = (object?)e.Data ?? DBNull.Value;
        cmd.Parameters["$key_plain"].Value = (object?)e.KeyPlain ?? DBNull.Value;
    }

    protected static string IndexSql(string table) => $"""
        CREATE INDEX IF NOT EXISTS {Quote("ix_" + table + "_ts")} ON {Quote(table)}(ts);
        CREATE INDEX IF NOT EXISTS {Quote("ix_" + table + "_kind_ts")} ON {Quote(table)}(kind, ts);
        """;
}

/// <summary>所有普通应用共用的表结构：与 os_events 同构的 11 列。</summary>
public sealed class GenericAppSchema : AppSchema
{
    public static readonly GenericAppSchema Instance = new();

    private GenericAppSchema()
    {
    }

    public override string Collector => "generic";
    public override int Version => 1;

    public override string CreateTableSql(string table) => $"""
        CREATE TABLE IF NOT EXISTS {Quote(table)} ({BaseColumns});
        {IndexSql(table)}
        """;

    public override string InsertSql(string table) =>
        $"INSERT INTO {Quote(table)}({BaseInsertColumns}) VALUES({BaseInsertValues});";

    public override void AddParameters(SqliteCommand cmd) => AddBaseParameters(cmd);

    public override void Bind(SqliteCommand cmd, EventRecord e) => BindBase(cmd, e);
}

/// <summary>
/// Chrome 扩展是 chrome.exe 的专用采集方式：在通用 11 列之外，额外保存扩展上报的
/// eid、标签页、窗口、切换类型与 SPA 标记。
/// </summary>
public sealed class ChromeAppSchema : AppSchema
{
    public static readonly ChromeAppSchema Instance = new();

    private ChromeAppSchema()
    {
    }

    public override string Collector => "chrome-extension";
    public override int Version => 1;

    public override string CreateTableSql(string table) => $"""
        CREATE TABLE IF NOT EXISTS {Quote(table)} ({BaseColumns},
          eid TEXT, tab_id INTEGER, window_id INTEGER, transition TEXT, spa INTEGER);
        {IndexSql(table)}
        """;

    public override string InsertSql(string table) =>
        $"INSERT INTO {Quote(table)}({BaseInsertColumns}, eid, tab_id, window_id, transition, spa) " +
        "VALUES($ts, $kind, $source, $pid, $hwnd, $app, $title, $url, $session, $data, $key_plain, " +
        "$eid, $tab_id, $window_id, $transition, $spa);";

    public override void AddParameters(SqliteCommand cmd)
    {
        AddBaseParameters(cmd);
        cmd.Parameters.Add("$eid", SqliteType.Text);
        cmd.Parameters.Add("$tab_id", SqliteType.Integer);
        cmd.Parameters.Add("$window_id", SqliteType.Integer);
        cmd.Parameters.Add("$transition", SqliteType.Text);
        cmd.Parameters.Add("$spa", SqliteType.Integer);
    }

    public override void Bind(SqliteCommand cmd, EventRecord e)
    {
        BindBase(cmd, e);

        string? eid = null;
        string? transition = null;
        long? tabId = null;
        long? windowId = null;
        int? spa = null;

        if (!string.IsNullOrEmpty(e.Data))
        {
            try
            {
                using var doc = JsonDocument.Parse(e.Data);
                var root = doc.RootElement;
                if (root.ValueKind == JsonValueKind.Object)
                {
                    if (root.TryGetProperty("eid", out var el) && el.ValueKind == JsonValueKind.String)
                    {
                        eid = el.GetString();
                    }

                    if (root.TryGetProperty("transition", out el) && el.ValueKind == JsonValueKind.String)
                    {
                        transition = el.GetString();
                    }

                    if (root.TryGetProperty("tab_id", out el) && el.TryGetInt64(out var tab))
                    {
                        tabId = tab;
                    }

                    if (root.TryGetProperty("window_id", out el) && el.TryGetInt64(out var window))
                    {
                        windowId = window;
                    }

                    if (root.TryGetProperty("spa", out el) && el.ValueKind is JsonValueKind.True or JsonValueKind.False)
                    {
                        spa = el.GetBoolean() ? 1 : 0;
                    }
                }
            }
            catch (JsonException)
            {
                // data 损坏时只丢扩展字段，事件本身仍然落库。
            }
        }

        cmd.Parameters["$eid"].Value = (object?)eid ?? DBNull.Value;
        cmd.Parameters["$tab_id"].Value = (object?)tabId ?? DBNull.Value;
        cmd.Parameters["$window_id"].Value = (object?)windowId ?? DBNull.Value;
        cmd.Parameters["$transition"].Value = (object?)transition ?? DBNull.Value;
        cmd.Parameters["$spa"].Value = (object?)spa ?? DBNull.Value;
    }
}

/// <summary>按应用名选择表结构。新增专用采集器时在这里登记。</summary>
public static class AppSchemas
{
    public static AppSchema For(string app) =>
        string.Equals(app, "chrome.exe", StringComparison.OrdinalIgnoreCase)
            ? ChromeAppSchema.Instance
            : GenericAppSchema.Instance;
}
