namespace BehaviorCollector.Core.Trajectory;

/// <summary>
/// 轨迹写入端。轨迹数据量大、时效性强，不走 EventBus/BatchWriter 的事件通道，
/// 由采集器按批交给实现方（分段文件、独立表或专用存储）。
/// 具体存储格式在真正实现轨迹采集时再定；当前只提供 <see cref="NullTrajectorySink"/> 占位。
/// </summary>
public interface ITrajectorySink
{
    /// <summary>追加一批采样点；同一段内按时间递增。</summary>
    ValueTask AppendBatchAsync(IReadOnlyList<TrajectoryPoint> points, CancellationToken cancellationToken);

    /// <summary>把缓冲中的段落盘；停机前必须调用。</summary>
    ValueTask FlushAsync(CancellationToken cancellationToken);
}
