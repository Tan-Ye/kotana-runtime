using System.Text;
using BehaviorCollector.Core.Browser;
using BehaviorCollector.Core.Models;
using BehaviorCollector.Core.Privacy;
using BehaviorCollector.Core.Storage;
using BehaviorCollector.Core.Util;
using Microsoft.Data.Sqlite;

namespace BehaviorCollector.Tests;

public sealed class SecurityAndReliabilityTests
{
    [Fact]
    public void BrowserEventMapper_NonStringTypeOrKind_ReturnsNullWithoutThrowing()
    {
        Assert.Null(BrowserEventMapper.Map("""{"type":123,"kind":"browser.nav"}""", 1));
        Assert.Null(BrowserEventMapper.Map("""{"type":null,"kind":"browser.nav"}""", 1));
        Assert.Null(BrowserEventMapper.Map("""{"type":"event","kind":456}""", 1));
        Assert.Null(BrowserEventMapper.Map("""{"type":"event","kind":{}}""", 1));
        Assert.Null(BrowserEventMapper.Map("""{"type":"event","kind":null}""", 1));
    }

    [Fact]
    public async Task BoundedLineReader_ReadsValidLinesAndRejectsOversizedLine()
    {
        var bytes = Encoding.UTF8.GetBytes("hello\r\nworld\n");
        using var stream = new MemoryStream(bytes);
        using var reader = new BoundedLineReader(stream, new UTF8Encoding(false), maxChars: 16);

        Assert.Equal("hello", await reader.ReadLineAsync());
        Assert.Equal("world", await reader.ReadLineAsync());
        Assert.Null(await reader.ReadLineAsync());

        var oversized = Encoding.UTF8.GetBytes(new string('a', 32) + "\n");
        using var bigStream = new MemoryStream(oversized);
        using var bigReader = new BoundedLineReader(bigStream, new UTF8Encoding(false), maxChars: 16);
        await Assert.ThrowsAsync<InvalidDataException>(async () => await bigReader.ReadLineAsync());
    }

    [Fact]
    public void EventStore_RolledBackExternalTransaction_DoesNotPoisonCache()
    {
        var dir = Path.Combine(Path.GetTempPath(), "bc-rollback-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        var dbPath = Path.Combine(dir, "events.db");

        try
        {
            Database.EnsureCreated(dbPath);
            var store = new EventStore();
            var sample = new EventRecord
            {
                Ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                Kind = "input.click",
                Source = "input",
                App = "notepad.exe",
                Title = "Untitled",
                Data = "{}",
            };

            using (var conn = Database.CreateConnection(dbPath))
            using (var tx = conn.BeginTransaction())
            {
                Assert.Equal(1, store.InsertBatch(conn, [sample], tx));
                tx.Rollback();
            }

            // 事务回滚后，同实例再次写入必须重新建表并成功落库，不能因脏缓存报 no such table。
            using (var conn = Database.CreateConnection(dbPath))
            {
                Assert.Equal(1, store.InsertBatch(conn, [sample]));
            }

            Assert.Equal(1, EventQuery.QueryStatus(dbPath).TotalEvents);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            TryDeleteDirectory(dir);
        }
    }

    [Fact]
    public void EventQuery_ExportJsonl_HandlesEmptyDbAndMalformedDataJson()
    {
        var dir = Path.Combine(Path.GetTempPath(), "bc-export-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        var dbPath = Path.Combine(dir, "events.db");

        try
        {
            Database.EnsureCreated(dbPath);

            // 空库（无事件表）时不应拼接无效 SQL 抛异常。
            using (var emptyOut = new MemoryStream())
            {
                Assert.Equal(0, EventQuery.ExportJsonl(dbPath, 0, long.MaxValue, emptyOut));
                Assert.Equal(0, emptyOut.Length);
            }

            // 写入一条带损坏 data JSON 的事件，ExportJsonl 应宽容降级为 null 而不崩溃。
            var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            using (var conn = Database.CreateConnection(dbPath))
            {
                new EventStore().InsertBatch(conn,
                [
                    new EventRecord
                    {
                        Ts = now,
                        Kind = "window.foreground",
                        Source = "window",
                        App = "code.exe",
                        Title = "Test",
                        Data = "{bad-json",
                    },
                ]);
            }

            using var outStream = new MemoryStream();
            var exported = EventQuery.ExportJsonl(dbPath, 0, now + 1000, outStream);
            Assert.Equal(1, exported);
            var line = Encoding.UTF8.GetString(outStream.ToArray()).Trim();
            Assert.Contains("\"data\":null", line);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            TryDeleteDirectory(dir);
        }
    }

    [Fact]
    public void BrowserSpoolImporter_RecoversOldAndImportingFiles()
    {
        var dir = Path.Combine(Path.GetTempPath(), "bc-spool-recover-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        var dbPath = Path.Combine(dir, "events.db");
        var spoolPath = Path.Combine(dir, "browser-spool.jsonl");

        try
        {
            Database.EnsureCreated(dbPath);
            File.WriteAllText(spoolPath + ".old",
                """{"type":"event","kind":"browser.nav","url":"https://old.test/1","title":"Old","tabId":1,"windowId":1,"eid":"o1"}""" + "\n");
            File.WriteAllText(spoolPath + ".importing",
                """{"type":"event","kind":"browser.nav","url":"https://imp.test/2","title":"Imp","tabId":2,"windowId":1,"eid":"i1"}""" + "\n");
            File.WriteAllText(spoolPath,
                """{"type":"event","kind":"browser.nav","url":"https://cur.test/3","title":"Cur","tabId":3,"windowId":1,"eid":"c1"}""" + "\n");

            var count = BrowserSpoolImporter.Import(dbPath, spoolPath, 1);

            Assert.Equal(3, count);
            Assert.False(File.Exists(spoolPath + ".old"));
            Assert.False(File.Exists(spoolPath + ".importing"));
            Assert.False(File.Exists(spoolPath));
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            TryDeleteDirectory(dir);
        }
    }

    [Fact]
    public void PlaintextPolicy_LiveEvaluator_ReflectsRevocationImmediately()
    {
        var active = true;
        var policy = new PlaintextPolicy(() => active, refreshIntervalMs: 0);
        Assert.True(policy.Enabled);

        active = false;
        Assert.False(policy.Enabled);
    }

    private static void TryDeleteDirectory(string path)
    {
        try
        {
            Directory.Delete(path, recursive: true);
        }
        catch (IOException)
        {
        }
    }
}
