using System.Text.Json;
using BehaviorCollector.App.Commands;
using BehaviorCollector.Core;
using BehaviorCollector.Core.Browser;
using BehaviorCollector.Core.Config;
using BehaviorCollector.Core.Diagnostics;
using BehaviorCollector.Core.Status;
using BehaviorCollector.Core.Storage;
using BehaviorCollector.Core.Util;

namespace BehaviorCollector.App.Api;

/// <summary>
/// BehaviorCollector 的唯一内部调用入口。
/// CLI、控制管道和后续调用方都从这里读写状态、查询事件、导出和发控制命令，
/// 不再各自拼管道名、各自判断数据库是否存在。
/// </summary>
public sealed class CollectorApi
{
    private readonly CollectorConfig _config;

    /// <summary>用数据目录和配置创建入口；dataDir 必须是绝对路径。</summary>
    public CollectorApi(
        string dataDir,
        CollectorConfig config,
        string dataDirSource = "program",
        string? version = null)
        : this(AppPaths.Create(dataDir), config, dataDirSource, version)
    {
    }

    /// <summary>用已经解析好的 AppPaths 和配置创建入口。</summary>
    public CollectorApi(
        AppPaths paths,
        CollectorConfig config,
        string dataDirSource = "program",
        string? version = null)
    {
        Paths = paths ?? throw new ArgumentNullException(nameof(paths));
        _config = config ?? throw new ArgumentNullException(nameof(config));
        DataDirSource = string.IsNullOrWhiteSpace(dataDirSource) ? "unknown" : dataDirSource;
        Version = version ?? AppBootstrap.Version;
        PipeName = BrowserConstants.ControlPipeNameFor(paths.DataDirectory);
    }

    public AppPaths Paths { get; }
    public string DataDirSource { get; }
    public string Version { get; }
    public string PipeName { get; }

    /// <summary>先读控制管道，失败或响应非法时回退到只读数据库。</summary>
    public string ReadStatusJson(bool preferPipe = true)
    {
        if (preferPipe &&
            ControlPipeClient.TrySend("status", out var liveJson, PipeName) &&
            IsJsonObject(liveJson) &&
            IsOk(liveJson))
        {
            return liveJson!;
        }

        var snapshot = EventQuery.QueryStatus(Paths.DatabasePath);
        var payload = BuildStatus(
            running: SingleInstance.IsRunning(Paths.DataDirectory),
            paused: snapshot.Paused,
            writtenCount: null,
            droppedCount: null,
            source: StatusReport.SourceDatabase,
            snapshot);
        return JsonSerializer.Serialize(payload, JsonDefaults.Indented);
    }

    /// <summary>控制管道内部使用的实时状态，使用调用方已知的 running/paused/计数器。</summary>
    public Dictionary<string, object?> BuildStatus(
        bool running,
        bool paused,
        long? writtenCount,
        long? droppedCount,
        string source,
        StatusSnapshot? snapshot = null)
    {
        snapshot ??= EventQuery.QueryStatus(Paths.DatabasePath);
        var inputHook = InputHookStatusStore.Read(Paths.InputHookStatusPath);
        return StatusReport.Create(
            Paths,
            _config.Storage.RetentionDays,
            running,
            paused,
            snapshot,
            inputHook,
            writtenCount,
            droppedCount,
            source,
            DataDirSource,
            Version);
    }

    public long Query(
        long fromMs,
        long toMs,
        Stream output,
        IReadOnlyList<string>? kinds = null,
        string? app = null)
    {
        EnsureDatabase();
        return EventQuery.QueryJsonl(Paths.DatabasePath, fromMs, toMs, output, kinds, app);
    }

    public EventStats Stats()
    {
        EnsureDatabase();
        return EventQuery.QueryStats(Paths.DatabasePath);
    }

    public string StatsJson()
    {
        var stats = Stats();
        var payload = new
        {
            schemaVersion = 1,
            total = stats.Total,
            minTs = stats.MinTs,
            maxTs = stats.MaxTs,
            kinds = stats.Kinds.Select(item => new { kind = item.Kind, count = item.Count }),
        };
        return JsonSerializer.Serialize(payload, JsonDefaults.Compact);
    }

    public long Export(Stream output, long fromMs, long toMs)
    {
        EnsureDatabase();
        return EventQuery.ExportJsonl(Paths.DatabasePath, fromMs, toMs, output);
    }

    public bool TrySendControl(string command, out string? responseJson)
    {
        return ControlPipeClient.TrySend(command, out responseJson, PipeName);
    }

    public void EnsureDatabase()
    {
        if (!File.Exists(Paths.DatabasePath))
        {
            throw new FileNotFoundException($"数据库不存在：{Paths.DatabasePath}", Paths.DatabasePath);
        }
    }

    private static bool IsJsonObject(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return false;
        }

        try
        {
            using var doc = JsonDocument.Parse(json);
            return doc.RootElement.ValueKind == JsonValueKind.Object;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static bool IsOk(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return false;
        }

        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind != JsonValueKind.Object ||
                !doc.RootElement.TryGetProperty("ok", out var ok))
            {
                return false;
            }

            return ok.ValueKind != JsonValueKind.False;
        }
        catch (JsonException)
        {
            return false;
        }
    }
}
