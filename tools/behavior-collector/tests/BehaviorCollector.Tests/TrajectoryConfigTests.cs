using BehaviorCollector.Core.Config;
using BehaviorCollector.Core.Trajectory;

namespace BehaviorCollector.Tests;

public sealed class TrajectoryConfigTests
{
    [Fact]
    public void Trajectory_IsDisabledByDefault_WithSaneBatchDefaults()
    {
        var config = new CollectorConfig();

        Assert.False(config.Collectors.Trajectory);
        Assert.False(config.Input.CollectMouseMove);
        Assert.Equal(60, config.Trajectory.SampleHz);
        Assert.Equal(5, config.Trajectory.FlushSeconds);
        Assert.Equal(16, config.Trajectory.MaxSegmentMb);
    }

    [Fact]
    public void Trajectory_NormalizeClampsOutOfRangeValues()
    {
        var config = new CollectorConfig();
        config.Trajectory.SampleHz = 0;
        config.Trajectory.FlushSeconds = 999;
        config.Trajectory.MaxSegmentMb = 0;

        config.Normalize();

        Assert.Equal(1, config.Trajectory.SampleHz);
        Assert.Equal(60, config.Trajectory.FlushSeconds);
        Assert.Equal(1, config.Trajectory.MaxSegmentMb);
    }

    [Fact]
    public async Task NullTrajectorySink_AcceptsPointsAndFlushWithoutSideEffects()
    {
        var point = new TrajectoryPoint(1, "test.exe", 10, 20, 1);

        await NullTrajectorySink.Instance.AppendBatchAsync([point], CancellationToken.None);
        await NullTrajectorySink.Instance.FlushAsync(CancellationToken.None);
    }
}
