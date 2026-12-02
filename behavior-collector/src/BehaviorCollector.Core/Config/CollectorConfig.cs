namespace BehaviorCollector.Core.Config;

/// <summary>
/// config.json 的强类型模型。所有字段都有可运行默认值，文件缺失时自动生成。
/// </summary>
public sealed class CollectorConfig
{
    public StorageConfig Storage { get; set; } = new();
    public CollectorsConfig Collectors { get; set; } = new();
    public InputConfig Input { get; set; } = new();
    public TrajectoryConfig Trajectory { get; set; } = new();
    public PrivacyConfig Privacy { get; set; } = new();
    public BatchConfig Batch { get; set; } = new();

    public void Normalize()
    {
        Storage ??= new StorageConfig();
        Collectors ??= new CollectorsConfig();
        Input ??= new InputConfig();
        Trajectory ??= new TrajectoryConfig();
        Privacy ??= new PrivacyConfig();
        Batch ??= new BatchConfig();

        Storage.RetentionDays = Math.Clamp(Storage.RetentionDays, 1, 3650);
        Storage.MaxDbSizeMb = Math.Clamp(Storage.MaxDbSizeMb, 100, 102_400);

        Input.MouseMoveHz = Math.Clamp(Input.MouseMoveHz, 1, 60);
        Input.IdleThresholdSeconds = Math.Clamp(Input.IdleThresholdSeconds, 10, 3600);

        Trajectory.SampleHz = Math.Clamp(Trajectory.SampleHz, 1, 240);
        Trajectory.FlushSeconds = Math.Clamp(Trajectory.FlushSeconds, 1, 60);
        Trajectory.MaxSegmentMb = Math.Clamp(Trajectory.MaxSegmentMb, 1, 256);

        Batch.MaxBatch = Math.Clamp(Batch.MaxBatch, 1, 10_000);
        Batch.FlushIntervalMs = Math.Clamp(Batch.FlushIntervalMs, 100, 10_000);

        Privacy.ExcludedApps ??= new List<string>();
    }
}

public sealed class StorageConfig
{
    public int RetentionDays { get; set; } = 90;
    public int MaxDbSizeMb { get; set; } = 2048;
}

public sealed class CollectorsConfig
{
    public bool Window { get; set; } = true;

    /// <summary>进程启停采集。默认关：日报和区间回放用 app.start/stop + 前台窗口就够，进程级事件约占总量 23% 且信息与 app 级重复。</summary>
    public bool Process { get; set; } = false;
    public bool Input { get; set; } = true;
    public bool Browser { get; set; } = true;

    /// <summary>
    /// 鼠标移动轨迹采集（第二种采集方式）。默认关；代码插槽见 TrajectoryCollector，
    /// 具体平台钩子与存储实现在启用前不会产生数据，也不占 events 表。
    /// </summary>
    public bool Trajectory { get; set; } = false;
}

public sealed class TrajectoryConfig
{
    /// <summary>采样频率上限；轨迹按这个频率降采样后交给 ITrajectorySink。</summary>
    public int SampleHz { get; set; } = 60;

    /// <summary>攒批写入间隔；轨迹点不逐条落库。</summary>
    public int FlushSeconds { get; set; } = 5;

    /// <summary>单个分段文件/数据库段的大小上限，超过就切新段。</summary>
    public int MaxSegmentMb { get; set; } = 16;
}

public sealed class InputConfig
{
    /// <summary>鼠标移动降采样频率上限。仅在 CollectMouseMove=true 时生效。</summary>
    public int MouseMoveHz { get; set; } = 20;

    /// <summary>是否采集鼠标移动轨迹。默认关：日报和区间回放用不上逐条移动，逐条移动占事件量约 25%。</summary>
    public bool CollectMouseMove { get; set; } = false;

    /// <summary>是否采集逐键事件（按键只存不可逆 HMAC）。默认关：需要的是输入密度而不是按键轨迹，逐键事件也会扩大全局钩子的暴露面。</summary>
    public bool CollectKeys { get; set; } = false;

    public int IdleThresholdSeconds { get; set; } = 60;
}

public sealed class PrivacyConfig
{
    /// <summary>明文按键默认关；打开后仍需运行 --enable-plaintext 做显式确认，两者同时成立才记录。</summary>
    public bool PlaintextKeys { get; set; }

    public List<string> ExcludedApps { get; set; } =
    [
        "*password*",
        "keepass*",
        "1password*",
        "bitwarden*",
        "*bank*",
    ];
}

public sealed class BatchConfig
{
    public int MaxBatch { get; set; } = 500;
    public int FlushIntervalMs { get; set; } = 1000;
}

public sealed class AutostartConfig
{
    /// <summary>ask | enabled | disabled。</summary>
    public string Mode { get; set; } = "ask";
}
