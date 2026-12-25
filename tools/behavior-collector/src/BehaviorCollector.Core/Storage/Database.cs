using System.Security.Cryptography;
using BehaviorCollector.Core.Models;
using Microsoft.Data.Sqlite;

namespace BehaviorCollector.Core.Storage;

/// <summary>
/// SQLite 初始化、schema 迁移与连接工厂。整个进程只有一个写连接（BatchWriter）。
/// v2 结构：apps 注册表 + os_events（操作系统层）+ 每个应用一张 app_&lt;slug&gt; 表。
/// </summary>
public static class Database
{
    public const int SchemaVersion = 2;

    private const string BaseSchema = """
        CREATE TABLE IF NOT EXISTS apps (
          id             INTEGER PRIMARY KEY AUTOINCREMENT,
          name           TEXT    NOT NULL UNIQUE,
          slug           TEXT    NOT NULL,
          table_name     TEXT    NOT NULL UNIQUE,
          collector      TEXT    NOT NULL,
          schema_version INTEGER NOT NULL,
          first_seen     INTEGER NOT NULL,
          last_seen      INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS os_events (
          id        INTEGER PRIMARY KEY AUTOINCREMENT,
          ts        INTEGER NOT NULL,
          kind      TEXT    NOT NULL,
          source    TEXT    NOT NULL,
          pid       INTEGER,
          hwnd      INTEGER,
          app       TEXT,
          title     TEXT,
          url       TEXT,
          session   INTEGER,
          data      TEXT,
          key_plain TEXT
        );

        CREATE INDEX IF NOT EXISTS ix_os_events_ts      ON os_events(ts);
        CREATE INDEX IF NOT EXISTS ix_os_events_kind_ts ON os_events(kind, ts);

        CREATE TABLE IF NOT EXISTS meta (
          key   TEXT PRIMARY KEY,
          value TEXT
        );

        CREATE TABLE IF NOT EXISTS collector_state (
          source        TEXT PRIMARY KEY,
          enabled       INTEGER,
          last_error    TEXT,
          last_event_at INTEGER
        );
        """;

    public static void EnsureCreated(string dbPath)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(dbPath)!);
        using var conn = CreateConnection(dbPath);
        using var pragma = conn.CreateCommand();

        // auto_vacuum 必须在建表前设置；对已有库不生效，但不影响使用。
        pragma.CommandText = "PRAGMA auto_vacuum=INCREMENTAL;";
        pragma.ExecuteNonQuery();

        var version = Convert.ToInt64(Scalar(conn, "PRAGMA user_version;"));
        using var transaction = conn.BeginTransaction();

        using (var cmd = conn.CreateCommand())
        {
            cmd.Transaction = transaction;
            cmd.CommandText = BaseSchema;
            cmd.ExecuteNonQuery();
        }

        if (version < SchemaVersion)
        {
            if (version >= 1 && TableExists(conn, transaction, EventTables.LegacyTable))
            {
                MigrateV1ToV2(conn, transaction);
            }

            using var bump = conn.CreateCommand();
            bump.Transaction = transaction;
            bump.CommandText = $"PRAGMA user_version={SchemaVersion};";
            bump.ExecuteNonQuery();
        }

        transaction.Commit();
    }

    public static SqliteConnection CreateConnection(string dbPath, bool readOnly = false)
    {
        var csb = new SqliteConnectionStringBuilder
        {
            DataSource = dbPath,
            Mode = readOnly ? SqliteOpenMode.ReadOnly : SqliteOpenMode.ReadWriteCreate,
            Pooling = false,
            DefaultTimeout = 10,
        };

        var conn = new SqliteConnection(csb.ToString());
        conn.Open();

        using var cmd = conn.CreateCommand();
        cmd.CommandText = "PRAGMA busy_timeout=10000;";
        cmd.ExecuteNonQuery();

        if (!readOnly)
        {
            cmd.CommandText = "PRAGMA journal_mode=WAL;";
            cmd.ExecuteNonQuery();
            cmd.CommandText = "PRAGMA synchronous=NORMAL;";
            cmd.ExecuteNonQuery();
        }

        return conn;
    }

    public static byte[] GetOrCreateSalt(string dbPath)
    {
        using var conn = CreateConnection(dbPath);
        var existing = GetMeta(conn, "install_salt");
        if (!string.IsNullOrEmpty(existing))
        {
            try
            {
                var bytes = Convert.FromHexString(existing);
                if (bytes.Length == 32)
                {
                    return bytes;
                }
            }
            catch (FormatException)
            {
                // 损坏的盐按不存在处理，重新生成。
            }
        }

        var salt = RandomNumberGenerator.GetBytes(32);
        SetMeta(conn, "install_salt", Convert.ToHexString(salt));
        SetMeta(conn, "install_id", Guid.NewGuid().ToString("N"));
        SetMeta(conn, "created_at", DateTimeOffset.UtcNow.ToString("O"));
        return salt;
    }

    public static string? GetMeta(SqliteConnection conn, string key)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT value FROM meta WHERE key=$key;";
        cmd.Parameters.AddWithValue("$key", key);
        return cmd.ExecuteScalar() as string;
    }

    public static void SetMeta(SqliteConnection conn, string key, string value)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "INSERT INTO meta(key,value) VALUES($key,$value) " +
                          "ON CONFLICT(key) DO UPDATE SET value=excluded.value;";
        cmd.Parameters.AddWithValue("$key", key);
        cmd.Parameters.AddWithValue("$value", value);
        cmd.ExecuteNonQuery();
    }

    private static void MigrateV1ToV2(SqliteConnection conn, SqliteTransaction transaction)
    {
        var rows = new List<EventRecord>();
        using (var read = conn.CreateCommand())
        {
            read.Transaction = transaction;
            read.CommandText = """
                SELECT ts, kind, source, pid, hwnd, app, title, url, session, data, key_plain
                FROM events;
                """;
            using var reader = read.ExecuteReader();
            while (reader.Read())
            {
                rows.Add(new EventRecord
                {
                    Ts = reader.GetInt64(0),
                    Kind = reader.GetString(1),
                    Source = reader.GetString(2),
                    Pid = reader.IsDBNull(3) ? null : reader.GetInt32(3),
                    Hwnd = reader.IsDBNull(4) ? null : reader.GetInt64(4),
                    App = reader.IsDBNull(5) ? null : reader.GetString(5),
                    Title = reader.IsDBNull(6) ? null : reader.GetString(6),
                    Url = reader.IsDBNull(7) ? null : reader.GetString(7),
                    Session = reader.IsDBNull(8) ? null : reader.GetInt32(8),
                    Data = reader.IsDBNull(9) ? null : reader.GetString(9),
                    KeyPlain = reader.IsDBNull(10) ? null : reader.GetString(10),
                });
            }
        }

        new EventStore().InsertBatch(conn, rows, transaction);

        // 旧表整体保留，便于回滚；身份不明的应用行只留在存档里。
        using var rename = conn.CreateCommand();
        rename.Transaction = transaction;
        rename.CommandText = $"ALTER TABLE {EventTables.LegacyTable} RENAME TO {EventTables.LegacyArchiveTable};";
        rename.ExecuteNonQuery();
    }

    private static bool TableExists(SqliteConnection conn, SqliteTransaction transaction, string name)
    {
        using var cmd = conn.CreateCommand();
        cmd.Transaction = transaction;
        cmd.CommandText = "SELECT 1 FROM sqlite_master WHERE type='table' AND name=$name;";
        cmd.Parameters.AddWithValue("$name", name);
        return cmd.ExecuteScalar() is not null;
    }

    private static object? Scalar(SqliteConnection conn, string sql)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = sql;
        return cmd.ExecuteScalar();
    }
}
