using System.Text;
using System.Text.Json;
using BehaviorCollector.Core.Config;
using BehaviorCollector.Core.Models;
using BehaviorCollector.Core.Storage;
using Microsoft.Data.Sqlite;

namespace BehaviorCollector.Tests;

public sealed class StorageTests : IDisposable
{
    private readonly string _dir;
    private readonly string _dbPath;

    public StorageTests()
    {
        _dir = Path.Combine(Path.GetTempPath(), "bc-tests-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(_dir);
        _dbPath = Path.Combine(_dir, "events.db");
    }

    public void Dispose()
    {
        try
        {
            Directory.Delete(_dir, recursive: true);
        }
        catch (IOException)
        {
        }
    }

    [Fact]
    public void EnsureCreated_CreatesSchemaAndStableSalt()
    {
        Database.EnsureCreated(_dbPath);
        var first = Database.GetOrCreateSalt(_dbPath);
        var second = Database.GetOrCreateSalt(_dbPath);

        Assert.Equal(32, first.Length);
        Assert.Equal(first, second);
    }

    [Fact]
    public void Insert_QueryAndExport_RoundTrip()
    {
        Database.EnsureCreated(_dbPath);
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        using (var conn = Database.CreateConnection(_dbPath))
        {
            new EventStore().InsertBatch(conn,
            [
                new EventRecord { Ts = now, Kind = "window.foreground", Source = "window", App = "test.exe", Title = "T", Session = 1, Data = """{"class":"X"}""" },
                new EventRecord { Ts = now, Kind = "input.key", Source = "input", App = "test.exe", Data = """{"vk_hash":"abc"}""", KeyPlain = null },
            ]);
        }

        var status = EventQuery.QueryStatus(_dbPath);
        Assert.Equal(2, status.TodayTotal);
        Assert.Equal(1, status.TodayByKind["window.foreground"]);
        Assert.Equal(2, status.TotalEvents);
        Assert.NotNull(status.LastEventAt);

        using var output = new MemoryStream();
        var exported = EventQuery.ExportJsonl(_dbPath, 0, long.MaxValue, output);
        Assert.Equal(2, exported);

        var jsonl = Encoding.UTF8.GetString(output.ToArray());
        var lines = jsonl.Split('\n', StringSplitOptions.RemoveEmptyEntries);
        Assert.Equal(2, lines.Length);
        var osLine = Assert.Single(lines, line => line.Contains("\"table\":\"os_events\""));
        Assert.Contains("\"kind\":\"window.foreground\"", osLine);
        Assert.Contains("\"data\":{\"class\":\"X\"}", osLine);
        Assert.Contains(lines, line => line.Contains("\"table\":\"app_test\"") && line.Contains("\"kind\":\"input.key\""));
    }

    [Fact]
    public void Insert_RoutesOsEventsAndAppEvents_AndDropsUnknownIdentity()
    {
        Database.EnsureCreated(_dbPath);
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        using (var conn = Database.CreateConnection(_dbPath))
        {
            new EventStore().InsertBatch(conn,
            [
                new EventRecord { Ts = now, Kind = "window.foreground", Source = "window", App = "test.exe" },
                new EventRecord { Ts = now, Kind = "input.key", Source = "input", App = "test.exe", Data = "{}" },
                new EventRecord { Ts = now, Kind = "input.click", Source = "input", App = null },
                new EventRecord { Ts = now, Kind = "input.click", Source = "input", App = "unknown.exe" },
                new EventRecord { Ts = now, Kind = "window.foreground", Source = "window", App = "unknown.exe" },
                new EventRecord { Ts = now, Kind = "window.foreground", Source = "window", App = null },
            ]);
        }

        using var readonlyConn = Database.CreateConnection(_dbPath, readOnly: true);
        Assert.Equal(1, Scalar(readonlyConn, "SELECT COUNT(*) FROM os_events;"));
        Assert.Equal(0, Scalar(readonlyConn, "SELECT COUNT(*) FROM os_events WHERE app IS NULL OR app='unknown.exe';"));
        Assert.Equal(1, Scalar(readonlyConn, "SELECT COUNT(*) FROM apps;"));
        Assert.Equal("app_test", ScalarString(readonlyConn, "SELECT table_name FROM apps WHERE name='test.exe';"));
        Assert.Equal(1, Scalar(readonlyConn, "SELECT COUNT(*) FROM app_test;"));
        Assert.Equal(0, Scalar(readonlyConn, "SELECT COUNT(*) FROM os_events WHERE kind LIKE 'input.%';"));
    }

    [Fact]
    public void EnsureCreated_MigratesV1EventsIntoOsAndAppTables()
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        using (var conn = Database.CreateConnection(_dbPath))
        {
            conn.Execute("""
                CREATE TABLE events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    ts INTEGER NOT NULL,
                    kind TEXT NOT NULL,
                    source TEXT NOT NULL,
                    pid INTEGER,
                    hwnd INTEGER,
                    app TEXT,
                    title TEXT,
                    url TEXT,
                    session INTEGER,
                    data TEXT,
                    key_plain TEXT);
                """);
            using var cmd = conn.CreateCommand();
            cmd.CommandText =
                "INSERT INTO events(ts, kind, source, app) VALUES($ts, 'window.foreground', 'window', 'old.exe'), " +
                "($ts, 'input.key', 'input', 'old.exe');";
            cmd.Parameters.AddWithValue("$ts", now);
            cmd.ExecuteNonQuery();
            conn.Execute("PRAGMA user_version=1;");
        }

        Database.EnsureCreated(_dbPath);

        using var check = Database.CreateConnection(_dbPath, readOnly: true);
        Assert.Equal(1, Scalar(check, "SELECT COUNT(*) FROM os_events;"));
        Assert.Equal(1, Scalar(check, "SELECT COUNT(*) FROM apps WHERE name='old.exe';"));
        Assert.Equal(2, Scalar(check, "SELECT COUNT(*) FROM events_v1;"));
        Assert.Equal(1, Scalar(check, "SELECT COUNT(*) FROM os_events WHERE kind='window.foreground';"));
        Assert.Equal(2, Scalar(check, "PRAGMA user_version;"));
    }

    [Fact]
    public void Insert_ChromeEvents_UseExtensionSchemaColumns()
    {
        Database.EnsureCreated(_dbPath);
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        using (var conn = Database.CreateConnection(_dbPath))
        {
            new EventStore().InsertBatch(conn,
            [
                new EventRecord
                {
                    Ts = now,
                    Kind = "browser.nav",
                    Source = "browser",
                    App = "chrome.exe",
                    Url = "https://example.com/",
                    Data = """{"eid":"abc","tab_id":7,"window_id":2,"transition":"link","spa":true}""",
                },
            ]);
        }

        using (var conn = Database.CreateConnection(_dbPath, readOnly: true))
        {
            Assert.Equal("chrome-extension", ScalarString(conn, "SELECT collector FROM apps WHERE name='chrome.exe';"));
            Assert.Equal("abc", ScalarString(conn, "SELECT eid FROM app_chrome;"));
            Assert.Equal(7, Scalar(conn, "SELECT tab_id FROM app_chrome;"));
        }

        using var output = new MemoryStream();
        Assert.Equal(1, EventQuery.ExportJsonl(_dbPath, 0, long.MaxValue, output));
        var line = Encoding.UTF8.GetString(output.ToArray());
        Assert.Contains("\"table\":\"app_chrome\"", line);
        Assert.Contains("\"eid\":\"abc\"", line);
        Assert.Contains("\"tab_id\":7", line);
    }

    [Fact]
    public void QueryJsonl_ReturnsUnifiedStorageIndependentContract()
    {
        Database.EnsureCreated(_dbPath);
        const long from = 1_000;
        using (var conn = Database.CreateConnection(_dbPath))
        {
            new EventStore().InsertBatch(conn,
            [
                new EventRecord
                {
                    Ts = from + 20,
                    Kind = "input.click",
                    Source = "input",
                    Pid = 12,
                    Hwnd = 34,
                    App = "test.exe",
                    Title = "Test",
                    Session = 2,
                    Data = """{"action":"down","x":10}""",
                },
                new EventRecord
                {
                    Ts = from + 10,
                    Kind = "window.foreground",
                    Source = "window",
                    App = "test.exe",
                    Title = "Window",
                    Data = """{"fullscreen":false}""",
                },
                new EventRecord
                {
                    Ts = from + 30,
                    Kind = "browser.nav",
                    Source = "browser",
                    App = "chrome.exe",
                    Url = "https://example.com/",
                    Data = """{"eid":"abc","tab_id":7,"spa":true}""",
                },
            ]);
        }

        using var output = new MemoryStream();
        var count = EventQuery.QueryJsonl(_dbPath, from, from + 100, output);
        Assert.Equal(3, count);

        var lines = Encoding.UTF8.GetString(output.ToArray())
            .Split('\n', StringSplitOptions.RemoveEmptyEntries)
            .Select(line => JsonDocument.Parse(line))
            .ToArray();
        Assert.Equal(3, lines.Length);
        Assert.Equal(from + 10, lines[0].RootElement.GetProperty("ts").GetInt64());
        Assert.Equal("input.click", lines[1].RootElement.GetProperty("kind").GetString());
        Assert.Equal("browser.nav", lines[2].RootElement.GetProperty("kind").GetString());

        foreach (var line in lines)
        {
            var root = line.RootElement;
            Assert.False(root.TryGetProperty("table", out _));
            Assert.False(root.TryGetProperty("id", out _));
            Assert.False(root.TryGetProperty("key_plain", out _));
            Assert.True(root.GetProperty("data").ValueKind == JsonValueKind.Object);
        }

        Assert.Equal("test.exe", lines[1].RootElement.GetProperty("app").GetString());
        Assert.Equal(12, lines[1].RootElement.GetProperty("pid").GetInt32());
        Assert.Equal(10, lines[1].RootElement.GetProperty("data").GetProperty("x").GetInt32());
        Assert.Equal("abc", lines[2].RootElement.GetProperty("data").GetProperty("eid").GetString());
        Assert.Equal(7, lines[2].RootElement.GetProperty("data").GetProperty("tab_id").GetInt32());
    }

    [Fact]
    public void QueryJsonl_FiltersByHalfOpenRangeKindAndApp()
    {
        Database.EnsureCreated(_dbPath);
        const long from = 2_000;
        using (var conn = Database.CreateConnection(_dbPath))
        {
            new EventStore().InsertBatch(conn,
            [
                new EventRecord { Ts = from, Kind = "input.click", Source = "input", App = "test.exe", Data = "{}" },
                new EventRecord { Ts = from + 10, Kind = "input.wheel", Source = "input", App = "test.exe", Data = "{}" },
                new EventRecord { Ts = from + 20, Kind = "input.click", Source = "input", App = "other.exe", Data = "{}" },
                new EventRecord { Ts = from + 30, Kind = "input.click", Source = "input", App = "test.exe", Data = "{}" },
            ]);
        }

        using var output = new MemoryStream();
        var count = EventQuery.QueryJsonl(
            _dbPath,
            from,
            from + 30,
            output,
            ["input.click"],
            "test.exe");

        var lines = Encoding.UTF8.GetString(output.ToArray())
            .Split('\n', StringSplitOptions.RemoveEmptyEntries)
            .Select(line => JsonDocument.Parse(line))
            .ToArray();
        Assert.Equal(1, count);
        Assert.Single(lines);
        Assert.Equal(from, lines[0].RootElement.GetProperty("ts").GetInt64());
        Assert.Equal("input.click", lines[0].RootElement.GetProperty("kind").GetString());
        Assert.Equal("test.exe", lines[0].RootElement.GetProperty("app").GetString());
    }

    [Fact]
    public void QueryJsonl_NormalizesInvalidDataToEmptyObject()
    {
        Database.EnsureCreated(_dbPath);
        const long from = 3_000;
        using (var conn = Database.CreateConnection(_dbPath))
        {
            new EventStore().InsertBatch(conn,
            [
                new EventRecord { Ts = from, Kind = "input.click", Source = "input", App = "test.exe", Data = "not-json" },
                new EventRecord { Ts = from + 1, Kind = "input.wheel", Source = "input", App = "test.exe", Data = "[]" },
                new EventRecord { Ts = from + 2, Kind = "input.move", Source = "input", App = "test.exe", Data = null },
            ]);
        }

        using var output = new MemoryStream();
        Assert.Equal(3, EventQuery.QueryJsonl(_dbPath, from, from + 10, output));
        var lines = Encoding.UTF8.GetString(output.ToArray())
            .Split('\n', StringSplitOptions.RemoveEmptyEntries)
            .Select(line => JsonDocument.Parse(line))
            .ToArray();
        Assert.Equal(3, lines.Length);
        Assert.All(lines, line => Assert.Equal(JsonValueKind.Object, line.RootElement.GetProperty("data").ValueKind));
        Assert.All(lines, line => Assert.Empty(line.RootElement.GetProperty("data").EnumerateObject()));
    }

    [Fact]
    public void QueryStats_ReturnsCrossTableCountsAndRange()
    {
        Database.EnsureCreated(_dbPath);
        const long from = 4_000;
        using (var conn = Database.CreateConnection(_dbPath))
        {
            new EventStore().InsertBatch(conn,
            [
                new EventRecord { Ts = from + 2, Kind = "input.click", Source = "input", App = "test.exe", Data = "{}" },
                new EventRecord { Ts = from, Kind = "window.foreground", Source = "window", App = "test.exe", Data = "{}" },
                new EventRecord { Ts = from + 1, Kind = "input.click", Source = "input", App = "other.exe", Data = "{}" },
            ]);
        }

        var stats = EventQuery.QueryStats(_dbPath);
        Assert.Equal(3, stats.Total);
        Assert.Equal(from, stats.MinTs);
        Assert.Equal(from + 2, stats.MaxTs);
        Assert.Equal(2, stats.Kinds.Single(item => item.Kind == "input.click").Count);
        Assert.Equal(1, stats.Kinds.Single(item => item.Kind == "window.foreground").Count);
    }

    [Fact]
    public void Retention_DeletesEventsOlderThanConfiguredDays()
    {
        Database.EnsureCreated(_dbPath);
        var old = DateTimeOffset.UtcNow.AddDays(-100).ToUnixTimeMilliseconds();
        var recent = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        using (var conn = Database.CreateConnection(_dbPath))
        {
            new EventStore().InsertBatch(conn,
            [
                new EventRecord { Ts = old, Kind = "window.foreground", Source = "window", App = "test.exe" },
                new EventRecord { Ts = recent, Kind = "window.foreground", Source = "window", App = "test.exe" },
            ]);
        }

        using (var conn = Database.CreateConnection(_dbPath))
        {
            RetentionRunner.Run(conn, _dbPath, new CollectorConfig());
        }

        var status = EventQuery.QueryStatus(_dbPath);
        Assert.Equal(1, status.TotalEvents);
    }

    [Fact]
    public void Config_NormalizeClampsOutOfRangeValues()
    {
        var config = new CollectorConfig
        {
            Storage = new StorageConfig { RetentionDays = 0, MaxDbSizeMb = 1 },
            Input = new InputConfig { MouseMoveHz = 1000, IdleThresholdSeconds = 1 },
            Batch = new BatchConfig { MaxBatch = 0, FlushIntervalMs = 1 },
            Privacy = new PrivacyConfig { ExcludedApps = null! },
        };

        config.Normalize();

        Assert.Equal(1, config.Storage.RetentionDays);
        Assert.Equal(100, config.Storage.MaxDbSizeMb);
        Assert.Equal(60, config.Input.MouseMoveHz);
        Assert.Equal(10, config.Input.IdleThresholdSeconds);
        Assert.Equal(1, config.Batch.MaxBatch);
        Assert.Equal(100, config.Batch.FlushIntervalMs);
        Assert.NotNull(config.Privacy.ExcludedApps);
    }

    private static long Scalar(SqliteConnection conn, string sql)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = sql;
        return Convert.ToInt64(cmd.ExecuteScalar());
    }

    private static string? ScalarString(SqliteConnection conn, string sql)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = sql;
        return cmd.ExecuteScalar() as string;
    }
}

internal static class SqliteConnectionTestExtensions
{
    public static void Execute(this SqliteConnection conn, string sql)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }
}
