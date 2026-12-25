using BehaviorCollector.Core.Config;
using BehaviorCollector.Core.Events;
using BehaviorCollector.Core.Models;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace BehaviorCollector.Core.Storage;

/// <summary>
/// 唯一的数据库写者：从 EventBus 批量取事件，500 条或 1s 事务刷盘。
/// 保留期清理由 <see cref="RetentionService"/> 独立执行，这里只负责落库与停机排空。
/// </summary>
public sealed class BatchWriter : BackgroundService
{
    private readonly EventBus _bus;
    private readonly AppPaths _paths;
    private readonly ConfigService _config;
    private readonly ILogger<BatchWriter> _logger;
    private readonly EventStore _store = new();

    private long _written;
    private long _writeErrors;
    private long _lastWriteAt;

    public BatchWriter(EventBus bus, AppPaths paths, ConfigService config, ILogger<BatchWriter> logger)
    {
        _bus = bus;
        _paths = paths;
        _config = config;
        _logger = logger;
    }

    public long WrittenCount => Interlocked.Read(ref _written);
    public long WriteErrorCount => Interlocked.Read(ref _writeErrors);

    public DateTimeOffset? LastWriteAt
    {
        get
        {
            var ts = Interlocked.Read(ref _lastWriteAt);
            return ts > 0 ? DateTimeOffset.FromUnixTimeMilliseconds(ts) : null;
        }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        SqliteConnection? conn = null;
        try
        {
            conn = Database.CreateConnection(_paths.DatabasePath);
            _logger.LogInformation("批量写入已启动：{Path}", _paths.DatabasePath);

            while (!stoppingToken.IsCancellationRequested)
            {
                EventRecord? first = null;
                try
                {
                    if (await _bus.Reader.WaitToReadAsync(stoppingToken))
                    {
                        _bus.Reader.TryRead(out first);
                    }
                }
                catch (OperationCanceledException)
                {
                    break;
                }

                if (first is null)
                {
                    break;
                }

                var batch = new List<EventRecord>(_config.Current.Batch.MaxBatch) { first };
                await FillBatchAsync(batch, stoppingToken);
                await WriteBatchAsync(conn, batch);
            }
        }
        catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
        {
            _logger.LogCritical(ex, "批量写入服务异常退出：{Path}", _paths.DatabasePath);
        }
        finally
        {
            if (conn is not null)
            {
                await DrainAsync(conn);
            }

            conn?.Dispose();
            _logger.LogInformation("批量写入已停止，累计写入 {Count} 条", WrittenCount);
        }
    }

    private async Task FillBatchAsync(List<EventRecord> batch, CancellationToken ct)
    {
        var max = _config.Current.Batch.MaxBatch;
        var deadline = Environment.TickCount64 + _config.Current.Batch.FlushIntervalMs;

        while (batch.Count < max)
        {
            while (batch.Count < max && _bus.Reader.TryRead(out var e))
            {
                batch.Add(e);
            }

            if (batch.Count >= max || Environment.TickCount64 >= deadline || ct.IsCancellationRequested)
            {
                return;
            }

            try
            {
                await Task.Delay(50, ct);
            }
            catch (OperationCanceledException)
            {
                return;
            }
        }
    }

    private async Task WriteBatchAsync(SqliteConnection conn, List<EventRecord> batch)
    {
        if (batch.Count == 0)
        {
            return;
        }

        try
        {
            Interlocked.Add(ref _written, _store.InsertBatch(conn, batch));
            Interlocked.Exchange(ref _lastWriteAt, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "批量写入失败，重试一次（{Count} 条）", batch.Count);
            try
            {
                await Task.Delay(200, CancellationToken.None);
                Interlocked.Add(ref _written, _store.InsertBatch(conn, batch));
                Interlocked.Exchange(ref _lastWriteAt, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            }
            catch (Exception retryEx)
            {
                Interlocked.Add(ref _writeErrors, batch.Count);
                _logger.LogError(retryEx, "批量写入重试失败，丢弃 {Count} 条", batch.Count);
            }
        }
    }

    /// <summary>
    /// 停机排空。宿主在 ApplicationStopping 里补发 app.stop 并 Complete 总线，
    /// 但那个回调与本服务的取消在时间上可能重叠，所以这里最多等 3 秒，
    /// 期间持续取走新事件，确保最后一条事件也能落库。
    /// </summary>
    private async Task DrainAsync(SqliteConnection conn)
    {
        var max = _config.Current.Batch.MaxBatch;
        var batch = new List<EventRecord>(max);
        var deadline = Environment.TickCount64 + 3000;

        while (true)
        {
            while (batch.Count < max && _bus.Reader.TryRead(out var e))
            {
                batch.Add(e);
            }

            if (batch.Count >= max)
            {
                await WriteBatchAsync(conn, batch);
                batch.Clear();
                continue;
            }

            if (_bus.Reader.Completion.IsCompleted || Environment.TickCount64 >= deadline)
            {
                break;
            }

            await Task.Delay(25);
        }

        await WriteBatchAsync(conn, batch);
    }
}
