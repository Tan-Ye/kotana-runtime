using BehaviorCollector.Core.Config;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace BehaviorCollector.Core.Storage;

/// <summary>
/// 独立的保留期清理任务：启动 1 分钟后跑一次，之后每 6 小时一次。
/// 用自己的连接、可取消，避免长时间 DELETE / WAL checkpoint 卡住唯一写者
/// （BatchWriter 的写循环此前同步执行清理，停机时会丢队列）。
/// </summary>
public sealed class RetentionService : BackgroundService
{
    private static readonly TimeSpan StartupDelay = TimeSpan.FromMinutes(1);
    private static readonly TimeSpan Interval = TimeSpan.FromHours(6);

    private readonly AppPaths _paths;
    private readonly ConfigService _config;
    private readonly ILogger<RetentionService> _logger;

    public RetentionService(AppPaths paths, ConfigService config, ILogger<RetentionService> logger)
    {
        _paths = paths;
        _config = config;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            // 错开启动写高峰，也避免刚启动就删库时和 BrowserSpoolImporter 抢锁。
            await Task.Delay(StartupDelay, stoppingToken);
        }
        catch (OperationCanceledException)
        {
            return;
        }

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                using var conn = Database.CreateConnection(_paths.DatabasePath);
                RetentionRunner.Run(conn, _paths.DatabasePath, _config.Current, _logger, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "保留期清理失败，{Hours}h 后重试", Interval.TotalHours);
            }

            try
            {
                await Task.Delay(Interval, stoppingToken);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }
}
