using System.Diagnostics;
using System.Globalization;
using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using BehaviorCollector.App.Api;
using BehaviorCollector.Core;
using BehaviorCollector.Core.Browser;
using BehaviorCollector.Core.Config;
using BehaviorCollector.Core.Diagnostics;
using BehaviorCollector.Core.Status;
using BehaviorCollector.Core.Storage;
using BehaviorCollector.Core.Util;

namespace BehaviorCollector.App.Commands;

internal static class ControlPipeClient
{
    public static bool TrySend(
        string command,
        out string? responseJson,
        string pipeName,
        int timeoutMs = 1500)
    {
        responseJson = null;
        if (timeoutMs <= 0 || string.IsNullOrWhiteSpace(pipeName))
        {
            return false;
        }

        var timer = Stopwatch.StartNew();
        try
        {
            using var client = new NamedPipeClientStream(
                ".",
                pipeName,
                PipeDirection.InOut,
                PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            client.Connect(timeoutMs);

            var remainingMs = timeoutMs - (int)Math.Min(timer.ElapsedMilliseconds, int.MaxValue);
            if (remainingMs <= 0)
            {
                return false;
            }

            var encoding = new UTF8Encoding(false);
            using var reader = new StreamReader(client, encoding, leaveOpen: true);

            var payload = JsonSerializer.Serialize(new { cmd = command }, JsonDefaults.Compact);
            var bytes = encoding.GetBytes(payload + "\n");
            using var deadline = new CancellationTokenSource(remainingMs);
            var writeTask = client.WriteAsync(bytes, deadline.Token).AsTask();
            var writeCompleted = Task.WhenAny(writeTask, Task.Delay(remainingMs)).GetAwaiter().GetResult();
            if (!ReferenceEquals(writeCompleted, writeTask))
            {
                ObserveFault(writeTask);
                return false;
            }

            writeTask.GetAwaiter().GetResult();
            var readTask = reader.ReadLineAsync(deadline.Token).AsTask();
            var completed = Task.WhenAny(readTask, Task.Delay(remainingMs)).GetAwaiter().GetResult();
            if (!ReferenceEquals(completed, readTask))
            {
                // 某些管道实现不会及时响应 ReadLineAsync 的取消令牌；
                // 用硬超时兜底，返回前让后台读任务自行结束，避免客户端永远挂住。
                ObserveFault(readTask);
                return false;
            }

            responseJson = readTask.GetAwaiter().GetResult();
            return !string.IsNullOrWhiteSpace(responseJson);
        }
        catch (Exception)
        {
            responseJson = null;
            return false;
        }
    }

    private static void ObserveFault(Task task)
    {
        _ = task.ContinueWith(
            static t => _ = t.Exception,
            CancellationToken.None,
            TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously,
            TaskScheduler.Default);
    }
}

internal static class ControlCommand
{
    public static int Run(string command, string dataDir, CollectorConfig config)
    {
        var api = new CollectorApi(dataDir, config, "cli");
        if (!api.TrySendControl(command, out var responseJson) || responseJson is null)
        {
            Console.Error.WriteLine("BehaviorCollector 无头服务未在运行");
            return 1;
        }

        Console.WriteLine(responseJson);
        try
        {
            using var doc = JsonDocument.Parse(responseJson);
            if (doc.RootElement.ValueKind == JsonValueKind.Object &&
                doc.RootElement.TryGetProperty("ok", out var ok) &&
                ok.ValueKind == JsonValueKind.False)
            {
                return 1;
            }

            return 0;
        }
        catch (JsonException)
        {
            return 2;
        }
    }
}

internal static class StatusCommand
{
    public static int Run(string dataDir, string dataDirSource, CollectorConfig? defaults = null)
    {
        var paths = AppPaths.Create(dataDir);
        using var config = new ConfigService(paths.InstanceConfigPath, defaults ?? new CollectorConfig());
        config.Load(createIfMissing: false);

        try
        {
            var api = new CollectorApi(paths, config.Current, dataDirSource);
            var json = api.ReadStatusJson();

            // 管道返回的是紧凑 JSON；统一按 CLI 的缩进格式输出。
            using var doc = JsonDocument.Parse(json);
            Console.WriteLine(JsonSerializer.Serialize(doc.RootElement, JsonDefaults.Indented));
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"读取状态失败：{ex.Message}");
            return 2;
        }
    }
}

internal static class QueryCommand
{
    public static int Run(string[] args, string dataDir, CollectorConfig defaults)
    {
        long? fromMs = null;
        long? toMs = null;
        var kinds = new List<string>();
        string? app = null;

        for (var i = 0; i < args.Length; i++)
        {
            switch (args[i].ToLowerInvariant())
            {
                case "--from-ms":
                    if (i + 1 >= args.Length || !long.TryParse(args[++i], NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedFrom))
                    {
                        return Error("--from-ms 需要 Unix 毫秒整数");
                    }

                    fromMs = parsedFrom;
                    break;
                case "--to-ms":
                    if (i + 1 >= args.Length || !long.TryParse(args[++i], NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedTo))
                    {
                        return Error("--to-ms 需要 Unix 毫秒整数");
                    }

                    toMs = parsedTo;
                    break;
                case "--kind":
                    if (i + 1 >= args.Length || string.IsNullOrWhiteSpace(args[++i]))
                    {
                        return Error("--kind 需要事件类型");
                    }

                    kinds.Add(args[i]);
                    break;
                case "--app":
                    if (i + 1 >= args.Length || string.IsNullOrWhiteSpace(args[++i]))
                    {
                        return Error("--app 需要应用名");
                    }

                    app = args[i];
                    break;
                case "--format":
                    if (i + 1 >= args.Length || !string.Equals(args[++i], "jsonl", StringComparison.OrdinalIgnoreCase))
                    {
                        return Error("当前只支持 --format jsonl");
                    }

                    break;
                default:
                    return Error($"未知参数：{args[i]}");
            }
        }

        if (fromMs is null || toMs is null || toMs <= fromMs)
        {
            return Error("query 必须提供有效的 --from-ms 和 --to-ms，且 --to-ms 大于 --from-ms");
        }

        var paths = AppPaths.Create(dataDir);
        using var config = new ConfigService(paths.InstanceConfigPath, defaults);
        config.Load(createIfMissing: false);
        var api = new CollectorApi(paths, config.Current, "cli");
        try
        {
            using var stdout = Console.OpenStandardOutput();
            api.Query(fromMs.Value, toMs.Value, stdout, kinds, app);
            return 0;
        }
        catch (FileNotFoundException ex)
        {
            return Error(ex.Message);
        }
    }

    public static int RunStats(string[] args, string dataDir, CollectorConfig defaults)
    {
        for (var i = 0; i < args.Length; i++)
        {
            if (string.Equals(args[i], "--format", StringComparison.OrdinalIgnoreCase) &&
                i + 1 < args.Length &&
                string.Equals(args[i + 1], "json", StringComparison.OrdinalIgnoreCase))
            {
                i++;
                continue;
            }

            return Error("stats 当前只支持 --format json");
        }

        var paths = AppPaths.Create(dataDir);
        using var config = new ConfigService(paths.InstanceConfigPath, defaults);
        config.Load(createIfMissing: false);
        var api = new CollectorApi(paths, config.Current, "cli");
        try
        {
            Console.WriteLine(api.StatsJson());
            return 0;
        }
        catch (FileNotFoundException ex)
        {
            return Error(ex.Message);
        }
    }

    private static int Error(string message)
    {
        Console.Error.WriteLine(message);
        return 2;
    }
}

internal static class ExportCommand
{
    public static int Run(string[] args, string dataDir, CollectorConfig defaults)
    {
        var from = DateTime.Today;
        var toExclusive = from.AddDays(1);
        string? outputPath = null;

        for (var i = 0; i < args.Length; i++)
        {
            switch (args[i].ToLowerInvariant())
            {
                case "--from":
                    if (i + 1 >= args.Length || !TryParseDate(args[++i], out from))
                    {
                        return Error("--from 需要 yyyy-MM-dd 格式的日期");
                    }

                    break;
                case "--to":
                    if (i + 1 >= args.Length || !TryParseDate(args[++i], out var toInclusive))
                    {
                        return Error("--to 需要 yyyy-MM-dd 格式的日期");
                    }

                    toExclusive = toInclusive.AddDays(1);
                    break;
                case "--out":
                    if (i + 1 >= args.Length)
                    {
                        return Error("--out 需要一个文件路径");
                    }

                    outputPath = args[++i];
                    break;
                case "--format":
                    if (i + 1 >= args.Length || !string.Equals(args[++i], "jsonl", StringComparison.OrdinalIgnoreCase))
                    {
                        return Error("当前只支持 --format jsonl");
                    }

                    break;
                default:
                    return Error($"未知参数：{args[i]}");
            }
        }

        if (toExclusive <= from)
        {
            return Error("--to 不能早于 --from");
        }

        var fromMs = new DateTimeOffset(from).ToUnixTimeMilliseconds();
        var toMs = new DateTimeOffset(toExclusive).ToUnixTimeMilliseconds();

        var paths = AppPaths.Create(dataDir);
        using var config = new ConfigService(paths.InstanceConfigPath, defaults);
        config.Load(createIfMissing: false);
        var api = new CollectorApi(paths, config.Current, "cli");
        try
        {
            if (outputPath is null)
            {
                using var stdout = Console.OpenStandardOutput();
                var count = api.Export(stdout, fromMs, toMs);
                Console.Error.WriteLine($"已导出 {count} 条到 stdout");
                return 0;
            }

            var fullPath = Path.GetFullPath(outputPath);
            Directory.CreateDirectory(Path.GetDirectoryName(fullPath)!);
            using (var file = File.Create(fullPath))
            {
                var count = api.Export(file, fromMs, toMs);
                Console.WriteLine($"已导出 {count} 条到 {fullPath}");
            }

            return 0;
        }
        catch (FileNotFoundException ex)
        {
            return Error(ex.Message);
        }
    }

    private static bool TryParseDate(string value, out DateTime date)
    {
        return DateTime.TryParseExact(value, "yyyy-MM-dd", CultureInfo.InvariantCulture,
            DateTimeStyles.None, out date);
    }

    private static int Error(string message)
    {
        Console.Error.WriteLine(message);
        return 2;
    }
}
