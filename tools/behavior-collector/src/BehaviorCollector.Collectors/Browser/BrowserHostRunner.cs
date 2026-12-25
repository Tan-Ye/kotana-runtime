using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using BehaviorCollector.Core;
using BehaviorCollector.Core.Browser;
using BehaviorCollector.Core.Config;
using BehaviorCollector.Core.Privacy;
using Microsoft.Extensions.Logging;

namespace BehaviorCollector.Collectors.Browser;

/// <summary>
/// Chrome Native Messaging 宿主（由 Chrome 以第一个参数 chrome-extension:// 启动）。
/// 把扩展消息转发给主程序的命名管道；主程序不在时落 browser-spool.jsonl。
/// 排除名单与浏览器采集开关在落盘前生效，避免敏感 URL 明文进 spool；
/// 处理成功后向扩展回 ack，未 ack 的消息由扩展在重连时重发。
/// 注意：stdout 是 Native Messaging 协议通道，绝不能打印日志。
/// </summary>
public static class BrowserHostRunner
{
    public static async Task<int> RunAsync(AppPaths paths, CollectorConfig config, CancellationToken ct)
    {
        var matcher = new ExclusionMatcher(config.Privacy.ExcludedApps);
        using var input = Console.OpenStandardInput();
        using var output = Console.OpenStandardOutput();
        using var forwarder = new PipeForwarder(
            paths.BrowserSpoolPath,
            BrowserConstants.BrowserPipeNameFor(paths.DataDirectory));

        while (!ct.IsCancellationRequested)
        {
            string? message;
            try
            {
                message = await NativeMessagingProtocol.ReadMessageAsync(input, ct);
            }
            catch (Exception)
            {
                // 协议错误/管道关闭：直接退出，Chrome 会重连。
                break;
            }

            if (message is null)
            {
                break;
            }

            var record = BrowserEventMapper.Map(message, null);
            if (record is null)
            {
                // 不是浏览器事件（扩展可能发来 ping 等），无需 ack。
                continue;
            }

            var eid = TryGetEid(message);

            // 采集关闭或命中排除名单：不转发、不落 spool，但回 ack 让扩展丢掉这条，
            // 否则扩展会一直重发，spool 里也会留下被排除的 URL。
            if (!config.Collectors.Browser ||
                matcher.IsExcluded(record.App, record.Title) ||
                matcher.IsExcluded(null, record.Url))
            {
                if (!await TryAckAsync(output, eid, ct))
                {
                    break;
                }

                continue;
            }

            if (forwarder.Forward(message) && !await TryAckAsync(output, eid, ct))
            {
                break;
            }
            // 管道与 spool 都写不进去时不 ack，扩展下次连接会重发。
        }

        return 0;
    }

    private static string? TryGetEid(string message)
    {
        try
        {
            using var doc = JsonDocument.Parse(message);
            return doc.RootElement.ValueKind == JsonValueKind.Object &&
                   doc.RootElement.TryGetProperty("eid", out var eid) &&
                   eid.ValueKind == JsonValueKind.String
                ? eid.GetString()
                : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static async Task<bool> TryAckAsync(Stream output, string? eid, CancellationToken ct)
    {
        if (string.IsNullOrEmpty(eid))
        {
            return true;
        }

        try
        {
            var json = JsonSerializer.Serialize(new { type = "ack", eid });
            await NativeMessagingProtocol.WriteMessageAsync(output, json, ct);
            return true;
        }
        catch (Exception)
        {
            // Chrome 侧已关闭：没有必要继续读消息，交给外层退出等重连。
            return false;
        }
    }

    private sealed class PipeForwarder : IDisposable
    {
        // spool 只是主程序离线时的缓冲，超过这个大小就整份轮转，避免写满磁盘。
        private const long MaxSpoolBytes = 16 * 1024 * 1024;

        private static readonly UTF8Encoding Utf8 = new(false);
        private readonly string _spoolPath;
        private readonly string _pipeName;
        private readonly object _spoolLock = new();
        private StreamWriter? _pipeWriter;
        private NamedPipeClientStream? _pipe;

        public PipeForwarder(string spoolPath, string pipeName)
        {
            _spoolPath = spoolPath;
            _pipeName = pipeName;
        }

        /// <summary>转发成功（写进管道或 spool）返回 true；两者都失败返回 false。</summary>
        public bool Forward(string message) => TryWritePipe(message) || TrySpool(message);

        private bool TryWritePipe(string message)
        {
            try
            {
                if (_pipeWriter is null)
                {
                    _pipe = new NamedPipeClientStream(".", _pipeName, PipeDirection.Out,
                        PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                    _pipe.Connect(150);
                    _pipeWriter = new StreamWriter(_pipe, Utf8, leaveOpen: true) { AutoFlush = true };
                }

                _pipeWriter.WriteLine(message);
                return true;
            }
            catch (Exception)
            {
                ClosePipe();
                return false;
            }
        }

        private bool TrySpool(string message)
        {
            var bytes = Utf8.GetBytes(message + Environment.NewLine);

            // 同一进程内顺序写；跨进程用 FileShare.ReadWrite + 重试降低碰撞。
            lock (_spoolLock)
            {
                try
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(_spoolPath)!);

                    var info = new FileInfo(_spoolPath);
                    if (info.Exists && info.Length + bytes.Length > MaxSpoolBytes)
                    {
                        // 轮转而不是无限追加：旧内容移到 .old，下次导入前可人工排查。
                        File.Move(_spoolPath, _spoolPath + ".old", overwrite: true);
                    }

                    for (var attempt = 0; ; attempt++)
                    {
                        try
                        {
                            using var stream = new FileStream(_spoolPath, FileMode.Append, FileAccess.Write,
                                FileShare.ReadWrite, 4096, FileOptions.None);
                            stream.Write(bytes);
                            return true;
                        }
                        catch (IOException) when (attempt < 2)
                        {
                            Thread.Sleep(50);
                        }
                    }
                }
                catch (Exception)
                {
                    // 写入缓冲也失败就只能丢弃，避免宿主崩溃导致 Chrome 疯狂重连。
                    return false;
                }
            }
        }

        private void ClosePipe()
        {
            try
            {
                _pipeWriter?.Dispose();
                _pipe?.Dispose();
            }
            catch (Exception)
            {
            }

            _pipeWriter = null;
            _pipe = null;
        }

        public void Dispose() => ClosePipe();
    }
}
