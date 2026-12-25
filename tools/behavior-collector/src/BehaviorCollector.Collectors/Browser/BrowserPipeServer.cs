using System.IO.Pipes;
#if WINDOWS
using System.Security.AccessControl;
using System.Security.Principal;
#endif
using System.Text;
using System.Text.Json;
using BehaviorCollector.Collectors.Privacy;
using BehaviorCollector.Collectors.Win32;
using BehaviorCollector.Core.Browser;
using BehaviorCollector.Core.Config;
using BehaviorCollector.Core.Events;
using BehaviorCollector.Core.Privacy;
using BehaviorCollector.Core.Util;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace BehaviorCollector.Collectors.Browser;

/// <summary>
/// 主程序侧的命名管道服务：接收 Native Host 转发的浏览器事件，写入 EventBus。
/// </summary>
public sealed class BrowserPipeServer : BackgroundService
{
    private readonly EventBus _bus;
    private readonly ConfigService _config;
    private readonly PauseState _pause;
    private readonly ILogger<BrowserPipeServer> _logger;
    private readonly string _pipeName;
    private readonly PrivacyPolicy? _privacy;

    /// <summary>扩展在断连回滚时会重发同一 eid，宿主按 eid 去重才算「至少投递一次」。</summary>
    private const int MaxSeenEids = 4096;

    private readonly object _eidGate = new();
    private readonly HashSet<string> _seenEids = new(StringComparer.Ordinal);
    private readonly Queue<string> _eidOrder = new();

    public BrowserPipeServer(
        EventBus bus,
        ConfigService config,
        PauseState pause,
        ILogger<BrowserPipeServer> logger,
        string pipeName,
        PrivacyPolicy? privacy = null)
    {
        _bus = bus;
        _config = config;
        _pause = pause;
        _logger = logger;
        _pipeName = string.IsNullOrWhiteSpace(pipeName)
            ? throw new ArgumentException("浏览器管道名不能为空", nameof(pipeName))
            : pipeName;
        _privacy = privacy;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!_config.Current.Collectors.Browser)
        {
            _logger.LogInformation("浏览器采集已在配置中关闭");
            return;
        }

        var consecutiveFailures = 0;

        while (!stoppingToken.IsCancellationRequested)
        {
            NamedPipeServerStream? server = null;
            try
            {
                server = CreateRestrictedPipeServer();

                if (consecutiveFailures > 0)
                {
                    _logger.LogInformation("浏览器管道监听已恢复（此前连续失败 {Count} 次）", consecutiveFailures);
                    consecutiveFailures = 0;
                }

                await server.WaitForConnectionAsync(stoppingToken);

                // 连接生命周期交给处理任务，避免 using 在任务读取前就把管道关掉。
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

                consecutiveFailures++;
                var delay = RetryDelay(consecutiveFailures);
                if (consecutiveFailures == 1)
                {
                    _logger.LogWarning(ex, "浏览器管道监听失败，{DelaySeconds}s 后重试", delay.TotalSeconds);
                }
                else
                {
                    _logger.LogDebug(ex, "浏览器管道监听仍失败（连续 {Count} 次），{DelaySeconds}s 后重试",
                        consecutiveFailures, delay.TotalSeconds);
                }

                try
                {
                    await Task.Delay(delay, stoppingToken);
                }
                catch (OperationCanceledException)
                {
                    break;
                }
            }
        }
    }

    private NamedPipeServerStream CreateRestrictedPipeServer()
    {
#if WINDOWS
        var user = WindowsIdentity.GetCurrent().User;
        if (user is not null)
        {
            var security = new PipeSecurity();
            security.AddAccessRule(new PipeAccessRule(user, PipeAccessRights.FullControl, AccessControlType.Allow));
            return NamedPipeServerStreamAcl.Create(
                _pipeName,
                PipeDirection.In,
                NamedPipeServerStream.MaxAllowedServerInstances,
                PipeTransmissionMode.Byte,
                PipeOptions.Asynchronous,
                inBufferSize: 0,
                outBufferSize: 0,
                pipeSecurity: security);
        }
#endif

        return new NamedPipeServerStream(
            _pipeName,
            PipeDirection.In,
            NamedPipeServerStream.MaxAllowedServerInstances,
            PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous);
    }

    private static TimeSpan RetryDelay(int consecutiveFailures)
    {
        var exponent = Math.Min(Math.Max(consecutiveFailures - 1, 0), 5);
        return TimeSpan.FromSeconds(Math.Min(30, Math.Pow(2, exponent)));
    }

    /// <summary>单条浏览器事件最大字符数，防止异常客户端发送无换行超大负载导致 OOM。</summary>
    private const int MaxBrowserLineChars = 256 * 1024;

    private async Task HandleClientAsync(NamedPipeServerStream server, CancellationToken ct)
    {
        await using (server)
        {
            try
            {
                using var reader = new BoundedLineReader(server, new UTF8Encoding(false), MaxBrowserLineChars, leaveOpen: true);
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

                    var eid = TryReadEid(line);
                    if (eid is not null && IsDuplicateEid(eid))
                    {
                        _logger.LogDebug("忽略重复的浏览器事件 {Eid}", eid);
                        continue;
                    }

                    var record = BrowserEventMapper.Map(line, Win32Util.CurrentSessionId);
                    if (record is null || _pause.IsPaused || !_config.Current.Collectors.Browser)
                    {
                        continue;
                    }

                    if (_privacy is not null &&
                        (_privacy.Matcher.IsExcluded(record.App, record.Title) ||
                         _privacy.Matcher.IsExcluded(null, record.Url)))
                    {
                        continue;
                    }

                    _bus.Emit(record);
                }
            }
            catch (Exception ex)
            {
                _logger.LogDebug(ex, "浏览器管道连接结束");
            }
        }
    }

    private static string? TryReadEid(string line)
    {
        try
        {
            using var doc = JsonDocument.Parse(line);
            if (doc.RootElement.ValueKind == JsonValueKind.Object &&
                doc.RootElement.TryGetProperty("eid", out var eid) &&
                eid.ValueKind == JsonValueKind.String)
            {
                var value = eid.GetString();
                return string.IsNullOrEmpty(value) ? null : value;
            }
        }
        catch (JsonException)
        {
        }

        return null;
    }

    private bool IsDuplicateEid(string eid)
    {
        lock (_eidGate)
        {
            if (!_seenEids.Add(eid))
            {
                return true;
            }

            _eidOrder.Enqueue(eid);
            while (_eidOrder.Count > MaxSeenEids)
            {
                _seenEids.Remove(_eidOrder.Dequeue());
            }

            return false;
        }
    }
}
