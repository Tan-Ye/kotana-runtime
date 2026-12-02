namespace BehaviorCollector.Core.Trajectory;

/// <summary>
/// 轨迹关闭时使用的空实现：不建目录、不写文件，调用开销为 0。
/// 启用轨迹采集时用真正的 sink 替换它即可，采集器代码不用改。
/// </summary>
public sealed class NullTrajectorySink : ITrajectorySink
{
    public static readonly NullTrajectorySink Instance = new();

    private NullTrajectorySink()
    {
    }

    public ValueTask AppendBatchAsync(IReadOnlyList<TrajectoryPoint> points, CancellationToken cancellationToken) =>
        ValueTask.CompletedTask;

    public ValueTask FlushAsync(CancellationToken cancellationToken) => ValueTask.CompletedTask;
}
