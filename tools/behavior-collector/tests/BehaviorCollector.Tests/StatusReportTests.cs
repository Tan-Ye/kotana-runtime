using System.Text.Json;
using BehaviorCollector.Core;
using BehaviorCollector.Core.Diagnostics;
using BehaviorCollector.Core.Status;
using BehaviorCollector.Core.Storage;
using BehaviorCollector.Core.Util;

namespace BehaviorCollector.Tests;

public sealed class StatusReportTests : IDisposable
{
    private readonly string _root;
    private readonly AppPaths _paths;

    public StatusReportTests()
    {
        _root = Path.Combine(Path.GetTempPath(), "bc-status-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(_root);
        _paths = AppPaths.Create(_root, "data");
        _paths.EnsureDirectories();
    }

    public void Dispose()
    {
        try
        {
            Directory.Delete(_root, recursive: true);
        }
        catch (IOException)
        {
        }
    }

    [Fact]
    public void Create_PipeAndDatabasePaths_ExposeSameKeys()
    {
        var snapshot = new StatusSnapshot(3, new Dictionary<string, int> { ["input.key"] = 3 }, 42,
            DateTimeOffset.UtcNow, 1024 * 1024, false);
        var hook = new InputHookStatus(InputHookStates.Running, null, DateTimeOffset.UtcNow, DateTimeOffset.UtcNow);

        var live = StatusReport.Create(_paths, 90, running: true, paused: false, snapshot, hook,
            writtenCount: 10, droppedCount: 2, StatusReport.SourcePipe);
        var fallback = StatusReport.Create(_paths, 90, running: false, paused: true, snapshot, hook,
            writtenCount: null, droppedCount: null, StatusReport.SourceDatabase);

        Assert.Equal(live.Keys.OrderBy(k => k, StringComparer.Ordinal),
            fallback.Keys.OrderBy(k => k, StringComparer.Ordinal));
        Assert.Equal(StatusReport.SourcePipe, live["source"]);
        Assert.Equal(StatusReport.SourceDatabase, fallback["source"]);
        Assert.Equal("running", live["inputHook"]);
        Assert.Null(fallback["writtenCount"]);
    }

    [Fact]
    public void Create_SerializesToCompactJson_WithExpectedValues()
    {
        var snapshot = new StatusSnapshot(0, new Dictionary<string, int>(), 0, null, 2L * 1024 * 1024, false);
        var report = StatusReport.Create(_paths, 30, running: true, paused: true, snapshot, null,
            writtenCount: 0, droppedCount: 0, StatusReport.SourcePipe);

        var json = JsonSerializer.Serialize(report, JsonDefaults.Compact);
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;

        Assert.True(root.GetProperty("ok").GetBoolean());
        Assert.True(root.GetProperty("running").GetBoolean());
        Assert.True(root.GetProperty("paused").GetBoolean());
        Assert.Equal(2.0, root.GetProperty("dbSizeMb").GetDouble(), precision: 3);
        Assert.Equal(30, root.GetProperty("retentionDays").GetInt32());
        Assert.Equal("unknown", root.GetProperty("inputHook").GetString());
        Assert.Equal(JsonValueKind.Null, root.GetProperty("lastEventAt").ValueKind);
    }
}
