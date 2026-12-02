using BehaviorCollector.Core.Models;
using Microsoft.Data.Sqlite;

namespace BehaviorCollector.Core.Storage;

/// <summary>
/// 事件写入路由：OS 类事件进 os_events；应用行为按 exe 路由到该应用的 app_&lt;slug&gt; 表。
/// 写入者只有一个（BatchWriter），这里不做并发控制；每批一个事务，首次见到的应用在事务内建表并注册。
/// </summary>
public sealed class EventStore
{
    private readonly Dictionary<string, string> _tableByApp = new(StringComparer.OrdinalIgnoreCase);
    private readonly HashSet<string> _ensuredTables = new(StringComparer.Ordinal);
    private bool _osEnsured;

    /// <summary>写入一批事件，返回实际落库条数；身份不明的应用事件被丢弃。</summary>
    public int InsertBatch(SqliteConnection conn, IReadOnlyList<EventRecord> events, SqliteTransaction? tx = null)
    {
        if (events.Count == 0)
        {
            return 0;
        }

        var ownsTransaction = tx is null;
        using var ownTx = ownsTransaction ? conn.BeginTransaction() : null;
        var transaction = tx ?? ownTx!;

        {
            EnsureOsTable(conn, transaction);

            var osRows = new List<EventRecord>();
            var groups = new Dictionary<string, List<EventRecord>>(StringComparer.Ordinal);
            var schemas = new Dictionary<string, AppSchema>(StringComparer.Ordinal);

            foreach (var e in events)
            {
                if (EventTables.IsOsKind(e.Kind))
                {
                    // 前台窗口/进程事件本身就是应用层信息，身份不明同样不落库。
                    if (EventTables.IsAppScopedOsKind(e.Kind) && EventTables.IsUnknownApp(e.App))
                    {
                        continue;
                    }

                    osRows.Add(e);
                    continue;
                }

                // 身份不明不建表、不落应用层事件。
                if (EventTables.IsUnknownApp(e.App))
                {
                    continue;
                }

                var (table, schema) = ResolveApp(conn, transaction, e.App!);
                schemas[table] = schema;
                if (!groups.TryGetValue(table, out var rows))
                {
                    rows = [];
                    groups[table] = rows;
                }

                rows.Add(e);
            }

            var written = 0;
            if (osRows.Count > 0)
            {
                written += InsertTable(conn, transaction, EventTables.OsTable, GenericAppSchema.Instance, osRows);
            }

            foreach (var (table, rows) in groups)
            {
                written += InsertTable(conn, transaction, table, schemas[table], rows);
            }

            if (ownsTransaction)
            {
                ownTx!.Commit();
            }

            return written;
        }
    }

    private static int InsertTable(
        SqliteConnection conn,
        SqliteTransaction transaction,
        string table,
        AppSchema schema,
        List<EventRecord> rows)
    {
        using var cmd = conn.CreateCommand();
        cmd.Transaction = transaction;
        cmd.CommandText = schema.InsertSql(table);
        schema.AddParameters(cmd);
        cmd.Prepare();

        var written = 0;
        foreach (var e in rows)
        {
            schema.Bind(cmd, e);
            written += cmd.ExecuteNonQuery();
        }

        return written;
    }

    private (string Table, AppSchema Schema) ResolveApp(
        SqliteConnection conn,
        SqliteTransaction transaction,
        string app)
    {
        var schema = AppSchemas.For(app);
        if (_tableByApp.TryGetValue(app, out var known))
        {
            return (known, schema);
        }

        var table = FindTableByName(conn, transaction, app);
        if (table is null)
        {
            table = AllocateTableName(conn, transaction, app);
            var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            using var cmd = conn.CreateCommand();
            cmd.Transaction = transaction;
            cmd.CommandText = """
                INSERT OR IGNORE INTO apps(name, slug, table_name, collector, schema_version, first_seen, last_seen)
                VALUES($name, $slug, $table, $collector, $version, $first, $last);
                """;
            cmd.Parameters.AddWithValue("$name", app);
            cmd.Parameters.AddWithValue("$slug", table["app_".Length..]);
            cmd.Parameters.AddWithValue("$table", table);
            cmd.Parameters.AddWithValue("$collector", schema.Collector);
            cmd.Parameters.AddWithValue("$version", schema.Version);
            cmd.Parameters.AddWithValue("$first", now);
            cmd.Parameters.AddWithValue("$last", now);
            cmd.ExecuteNonQuery();
        }

        EnsureAppTable(conn, transaction, table, schema);
        _tableByApp[app] = table;
        return (table, schema);
    }

    private void EnsureAppTable(SqliteConnection conn, SqliteTransaction transaction, string table, AppSchema schema)
    {
        if (_ensuredTables.Contains(table))
        {
            return;
        }

        using (var cmd = conn.CreateCommand())
        {
            cmd.Transaction = transaction;
            cmd.CommandText = schema.CreateTableSql(table);
            cmd.ExecuteNonQuery();
        }

        var storedVersion = ReadSchemaVersion(conn, transaction, table);
        if (storedVersion < schema.Version)
        {
            schema.Migrate(conn, table, storedVersion);
            using var update = conn.CreateCommand();
            update.Transaction = transaction;
            update.CommandText = "UPDATE apps SET schema_version=$version WHERE table_name=$table;";
            update.Parameters.AddWithValue("$version", schema.Version);
            update.Parameters.AddWithValue("$table", table);
            update.ExecuteNonQuery();
        }

        _ensuredTables.Add(table);
    }

    private void EnsureOsTable(SqliteConnection conn, SqliteTransaction transaction)
    {
        if (_osEnsured)
        {
            return;
        }

        using var cmd = conn.CreateCommand();
        cmd.Transaction = transaction;
        cmd.CommandText = GenericAppSchema.Instance.CreateTableSql(EventTables.OsTable);
        cmd.ExecuteNonQuery();
        _osEnsured = true;
    }

    private static string? FindTableByName(SqliteConnection conn, SqliteTransaction transaction, string app)
    {
        using var cmd = conn.CreateCommand();
        cmd.Transaction = transaction;
        cmd.CommandText = "SELECT table_name FROM apps WHERE name=$name;";
        cmd.Parameters.AddWithValue("$name", app);
        return cmd.ExecuteScalar() as string;
    }

    private static string AllocateTableName(SqliteConnection conn, SqliteTransaction transaction, string app)
    {
        var candidate = EventTables.AppTableName(app);
        using var cmd = conn.CreateCommand();
        cmd.Transaction = transaction;
        cmd.CommandText = "SELECT name FROM apps WHERE table_name=$table;";
        cmd.Parameters.AddWithValue("$table", candidate);
        var owner = cmd.ExecuteScalar() as string;
        if (owner is null || string.Equals(owner, app, StringComparison.OrdinalIgnoreCase))
        {
            return candidate;
        }

        return candidate + "_" + EventTables.ShortHash(app);
    }

    private static int ReadSchemaVersion(SqliteConnection conn, SqliteTransaction transaction, string table)
    {
        using var cmd = conn.CreateCommand();
        cmd.Transaction = transaction;
        cmd.CommandText = "SELECT schema_version FROM apps WHERE table_name=$table;";
        cmd.Parameters.AddWithValue("$table", table);
        var value = cmd.ExecuteScalar();
        return value is null or DBNull ? 0 : Convert.ToInt32(value);
    }
}
