using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using BehaviorCollector.App.Api;
using BehaviorCollector.Core;
using BehaviorCollector.Core.Browser;
using BehaviorCollector.Core.Config;
using BehaviorCollector.Core.Diagnostics;
using BehaviorCollector.Core.Events;
using BehaviorCollector.Core.Privacy;
using BehaviorCollector.Core.Status;
using BehaviorCollector.Core.Storage;
using BehaviorCollector.Core.Util;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace BehaviorCollector.App;

/// <summary>
/// 跨平台本地控制管道（Windows Named Pipe / macOS & Linux Unix Domain Socket），
/// 使用单行 JSON（NDJSON）供 CLI、JS、Rust 等外部程序控制和查询无头服务。
/// </summary>
internal sealed class ControlPipeServer : BackgroundService
{
    private readonly ConfigService _config;
    private readonly EventBus _bus;
    private readonly PauseState _pause;
    private readonly BatchWriter _writer;
    private readonly IHostApplicationLifetime _lifetime;
    private readonly ILogger<ControlPipeServer> _logger;
    private readonly string _pipeName;
    private readonly AppPaths _paths;
    private readonly string _dataDirSource;

    public ControlPipeServer(
        AppPaths paths,
        ConfigService config,
        EventBus bus,
        PauseState pause,
        BatchWriter writer,
        IHostApplicationLifetime lifetime,
        ILogger<ControlPipeServer> logger,
        string pipeName,
        string dataDirSource)
    {
        _paths = paths ?? throw new ArgumentNullException(nameof(paths));
        _config = config;
        _bus = bus;
        _pause = pause;
        _writer = writer;
        _lifetime = lifetime;
        _logger = logger;
        _pipeName = string.IsNullOrWhiteSpace(pipeName)
            ? throw new ArgumentException("控制管道名不能为空", nameof(pipeName))
            : pipeName;
        _dataDirSource = dataDirSource;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
#if !WINDOWS
        _logger.LogWarning(
            "控制管道运行在 Unix Domain Socket 上，未做「仅当前用户」访问限制；多用户主机请自行收紧 socket 目录权限");
#endif
        while (!stoppingToken.IsCancellationRequested)
        {
            NamedPipeServerStream? server = null;
            try
            {
                server = CreateServer();
                await server.WaitForConnectionAsync(stoppingToken);
                _ = HandleClientAsync(server, stoppingToken);
                server = null;
            }
            catch (OperationCanceledException)
            {
                if (server is not null)
                {
                    await server.DisposeAsync();
                }

                break;
            }
            catch (Exception ex)
            {
                if (server is not null)
                {
                    await server.DisposeAsync();
                }

                _logger.LogWarning(ex, "控制管道监听异常，1s 后重试");
                try
                {
                    await Task.Delay(1000, stoppingToken);
                }
                catch (OperationCanceledException)
                {
                    break;
                }
            }
        }
    }

    private NamedPipeServerStream CreateServer()
    {
        // CurrentUserOnly 本身就会限制当前用户访问；不能再传 PipeSecurity，
        // 否则 .NET 会抛 ArgumentException（'pipeSecurity' must be null ...）。
        return new NamedPipeServerStream(
            _pipeName,
            PipeDirection.InOut,
            NamedPipeServerStream.MaxAllowedServerInstances,
            PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
    }

    /// <summary>单条控制命令最大字符数，防止异常客户端发送无换行超大负载导致 OOM。</summary>
    private const int MaxControlLineChars = 64 * 1024;

    private async Task HandleClientAsync(NamedPipeServerStream server, CancellationToken ct)
    {
        await using (server)
        {
            try
            {
                var encoding = new UTF8Encoding(false);
                using var reader = new BoundedLineReader(server, encoding, MaxControlLineChars, leaveOpen: true);
                await using var writer = new StreamWriter(server, encoding, leaveOpen: true) { AutoFlush = true };

                while (!ct.IsCancellationRequested)
                {
                    var line = await reader.ReadLineAsync(ct);
                    if (line is null)
                    {
                        break;
                    }

                    if (string.IsNullOrWhiteSpace(line))
                    {
                        continue;
                    }

                    string response;
                    try
                    {
                        response = Dispatch(line);
                    }
                    catch (Exception ex)
                    {
                        // 单条请求失败不能让客户端永远等不到响应，也不能拖垮整个控制服务。
                        // 具体异常只进日志，管道对外保持稳定的错误形状。
                        _logger.LogError(ex, "控制管道请求处理失败");
                        response = JsonSerializer.Serialize(
                            new { schemaVersion = 1, ok = false, error = "internal_error" },
                            JsonDefaults.Compact);
                    }
                    await writer.WriteLineAsync(response);
                }
            }
            catch (Exception ex)
            {
                _logger.LogDebug(ex, "控制管道连接结束");
            }
        }
    }

    private string Dispatch(string line)
    {
        string? cmd = null;
        try
        {
            using var doc = JsonDocument.Parse(line);
            if (doc.RootElement.ValueKind == JsonValueKind.Object &&
                doc.RootElement.TryGetProperty("cmd", out var cmdEl) &&
                cmdEl.ValueKind == JsonValueKind.String)
            {
                cmd = cmdEl.GetString()?.Trim().ToLowerInvariant();
            }
        }
        catch (JsonException)
        {
            return JsonSerializer.Serialize(new { schemaVersion = 1, ok = false, error = "invalid_json" }, JsonDefaults.Compact);
        }

        switch (cmd)
        {
            case "ping":
                return JsonSerializer.Serialize(new { schemaVersion = 1, ok = true, pong = true }, JsonDefaults.Compact);

            case "pause":
                _pause.Set(true);
                return JsonSerializer.Serialize(new { schemaVersion = 1, ok = true, paused = _pause.IsPaused }, JsonDefaults.Compact);

            case "resume":
                _pause.Set(false);
                return JsonSerializer.Serialize(new { schemaVersion = 1, ok = true, paused = _pause.IsPaused }, JsonDefaults.Compact);

            case "toggle_pause":
                _pause.Toggle();
                return JsonSerializer.Serialize(new { schemaVersion = 1, ok = true, paused = _pause.IsPaused }, JsonDefaults.Compact);

            case "status":
                // 每次请求都取当前配置，配置热更新后状态里的 retentionDays 等字段立即生效。
                var api = new CollectorApi(_paths, _config.Current, _dataDirSource);
                var report = api.BuildStatus(
                    running: true,
                    paused: _pause.IsPaused,
                    writtenCount: _writer.WrittenCount,
                    droppedCount: _bus.DroppedCount,
                    source: StatusReport.SourcePipe);
                return JsonSerializer.Serialize(report, JsonDefaults.Compact);

            case "quit":
                _lifetime.StopApplication();
                return JsonSerializer.Serialize(new { schemaVersion = 1, ok = true, stopping = true }, JsonDefaults.Compact);

            default:
                return JsonSerializer.Serialize(new { schemaVersion = 1, ok = false, error = "unknown_command" }, JsonDefaults.Compact);
        }
    }
}
