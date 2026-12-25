using BehaviorCollector.Core.Config;
using BehaviorCollector.Core.Trajectory;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace BehaviorCollector.Collectors;

/// <summary>
/// 鼠标移动轨迹采集（第二种采集方式）。
///
/// 当前只留插槽，不安装任何平台钩子、不产生数据：
/// - 默认 <c>collectors.trajectory=false</c>，启动后直接返回；
/// - 打开后也只做定时 flush，采样实现待接入（见下方 TODO）；
/// - 轨迹点走 <see cref="ITrajectorySink"/>，不经过 EventBus/BatchWriter 的 5 万条事件通道，
///   避免高频点挤占普通事件的背压预算；具体存储格式（分段文件或独立表）在实现时再定。
/// </summary>
public sealed class TrajectoryCollector : BackgroundService
{
    private readonly ConfigService _config;
    private readonly ITrajectorySink _sink;
    private readonly ILogger<TrajectoryCollector> _logger;

    public TrajectoryCollector(
        ConfigService config,
        ITrajectorySink sink,
        ILogger<TrajectoryCollector> logger)
    {
        _config = config;
        _sink = sink;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!_config.Current.Collectors.Trajectory)
        {
            _logger.LogInformation("轨迹采集已在配置中关闭（collectors.trajectory=false）");
            return;
        }

        _logger.LogWarning("轨迹采集已启用，但采样实现尚未接入；本次运行不会产生轨迹数据");

        try
        {
            while (!stoppingToken.IsCancellationRequested)
            {
                await Task.Delay(TimeSpan.FromSeconds(_config.Current.Trajectory.FlushSeconds), stoppingToken);

                // TODO(轨迹采集)：
                // 1. 平台钩子：Windows 用 SharpHook 的 MouseMoved，macOS/Linux 各自平台适配；
                // 2. 按 trajectory.sampleHz 降采样，坐标与前台应用一起记（应用身份不明则丢弃）；
                // 3. 暂停 / 空闲 / 排除名单的判断与 InputCollector 保持一致；
                // 4. 攒到 trajectory.flushSeconds 或 maxSegmentMb 时调用 _sink.AppendBatchAsync；
                // 5. 实现专用 ITrajectorySink（如 data/trajectory/<app>/<session>.jsonl.zst），
                //    并给轨迹单独的保留期，不参与 events.db 的 retention。
                await _sink.FlushAsync(stoppingToken);
            }
        }
        catch (OperationCanceledException)
        {
            // 正常停机。
        }
        finally
        {
            await _sink.FlushAsync(CancellationToken.None);
        }
    }
}
