namespace BehaviorCollector.Core.Privacy;

/// <summary>全局暂停状态：暂停期间除 pause.start/end 外不采集。</summary>
public sealed class PauseState
{
    private int _paused;

    public bool IsPaused => Volatile.Read(ref _paused) != 0;

    public event Action<bool>? Changed;

    public bool Toggle() => Set(!IsPaused);

    public bool Set(bool paused)
    {
        var value = paused ? 1 : 0;
        var previous = Interlocked.Exchange(ref _paused, value);
        var changed = previous != value;
        if (changed)
        {
            Changed?.Invoke(paused);
        }

        return changed;
    }
}

/// <summary>明文按键是否在本次运行中生效（config + 确认标记同时成立，支持低开销动态复核）。</summary>
public sealed class PlaintextPolicy
{
    private readonly Func<bool>? _evaluator;
    private readonly long _refreshIntervalMs;
    private int _enabled;
    private long _lastCheckedTick;

    public PlaintextPolicy()
    {
    }

    /// <summary>构造带动态复核的策略：按键热路径按 refreshIntervalMs 节流检查标记与配置。</summary>
    public PlaintextPolicy(Func<bool> evaluator, int refreshIntervalMs = 1000)
    {
        _evaluator = evaluator ?? throw new ArgumentNullException(nameof(evaluator));
        _refreshIntervalMs = Math.Max(0, refreshIntervalMs);
        Refresh();
    }

    public bool Enabled
    {
        get
        {
            if (_evaluator is not null)
            {
                var now = Environment.TickCount64;
                var last = Volatile.Read(ref _lastCheckedTick);
                if (now - last >= _refreshIntervalMs)
                {
                    Refresh();
                }
            }

            return Volatile.Read(ref _enabled) != 0;
        }
        set => Interlocked.Exchange(ref _enabled, value ? 1 : 0);
    }

    /// <summary>立即重新评估明文策略（例如配置热更新时调用）。</summary>
    public void Refresh()
    {
        if (_evaluator is null)
        {
            return;
        }

        Interlocked.Exchange(ref _enabled, _evaluator() ? 1 : 0);
        Volatile.Write(ref _lastCheckedTick, Environment.TickCount64);
    }
}
