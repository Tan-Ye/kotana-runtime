using BehaviorCollector.Core.Diagnostics;
using BehaviorCollector.Core.Storage;

namespace BehaviorCollector.Core.Status;

/// <summary>
/// --status（读库兜底）与控制管道 status（实时）共用的字段集合。
/// 两条路径必须输出同一组键，否则脚本消费方会踩坑，因此统一从这里构造。
/// </summary>
public static class StatusReport
{
    public const string SourcePipe = "pipe";
    public const string SourceDatabase = "database";

    public static Dictionary<string, object?> Create(
        AppPaths paths,
        int retentionDays,
        bool running,
        bool paused,
        StatusSnapshot snapshot,
        InputHookStatus? inputHook,
        long? writtenCount,
        long? droppedCount,
        string source,
        string dataDirSource = "unknown",
        string? version = null)
    {
        return new Dictionary<string, object?>
        {
            ["schemaVersion"] = 1,
            ["version"] = version ?? "unknown",
            ["ok"] = running,
            ["running"] = running,
            ["paused"] = paused,
            ["source"] = source,
            ["dataDir"] = paths.DataDirectory,
            ["dataDirSource"] = dataDirSource,
            ["dbPath"] = paths.DatabasePath,
            ["dbSizeMb"] = Math.Round(snapshot.DbSizeBytes / 1024.0 / 1024.0, 2),
            ["retentionDays"] = retentionDays,
            ["todayTotal"] = snapshot.TodayTotal,
            ["todayByKind"] = snapshot.TodayByKind,
            ["totalEvents"] = snapshot.TotalEvents,
            ["lastEventAt"] = snapshot.LastEventAt is { } last ? last.UtcDateTime.ToString("O") : null,
            ["writtenCount"] = writtenCount,
            ["droppedCount"] = droppedCount,
            ["inputHook"] = inputHook?.State ?? "unknown",
            ["inputHookMessage"] = inputHook?.Message,
            ["inputHookUpdatedAt"] = inputHook?.UpdatedAt.UtcDateTime.ToString("O"),
            ["inputHookEnabledAt"] = inputHook?.EnabledAt?.UtcDateTime.ToString("O"),
        };
    }
}
