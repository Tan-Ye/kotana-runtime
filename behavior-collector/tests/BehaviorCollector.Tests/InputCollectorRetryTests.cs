using BehaviorCollector.Collectors;

namespace BehaviorCollector.Tests;

public sealed class InputCollectorRetryTests
{
    [Fact]
    public void ComputeRetryDelay_GrowsExponentiallyThenCaps()
    {
        // 1 → 2s, 2 → 4s, 3 → 8s, 4 → 16s，之后封顶 30s（指数也封顶到 5，避免 1<<n 溢出）。
        var expected = new (int Attempt, double Seconds)[]
        {
            (0, 2), (1, 2), (2, 4), (3, 8), (4, 16), (5, 30), (6, 30), (100, 30), (-3, 2),
        };

        foreach (var (attempt, seconds) in expected)
        {
            var delay = InputCollector.ComputeRetryDelay(attempt);
            Assert.Equal(seconds, delay.TotalSeconds, precision: 3);
        }
    }

    [Fact]
    public void ComputeRetryDelay_NeverExceedsMaxRetryDelaySeconds()
    {
        for (var attempt = 1; attempt <= 40; attempt++)
        {
            var delay = InputCollector.ComputeRetryDelay(attempt);
            Assert.True(delay.TotalSeconds >= 2, "退避不应小于 2s");
            Assert.True(delay.TotalSeconds <= InputCollector.MaxRetryDelaySeconds, "退避不应超过上限");
        }
    }
}
