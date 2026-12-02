namespace BehaviorCollector.Core.Config;

/// <summary>
/// 可执行程序自己的基础配置：默认实例的 dataDir、新实例的默认采集/隐私/保留设置，
/// 以及这台机器上的开机自启偏好。实例配置仍放在 &lt;dataDir&gt;/config.json。
/// </summary>
public sealed class ProgramConfig
{
    public int SchemaVersion { get; set; } = 1;

    /// <summary>默认实例的数据目录；相对路径以程序级 config.json 所在目录为基准。</summary>
    public string DataDir { get; set; } = "data-v2";

    /// <summary>新实例首次创建 &lt;dataDir&gt;/config.json 时复制的默认值。</summary>
    public CollectorConfig Defaults { get; set; } = new();

    public AutostartConfig Autostart { get; set; } = new();

    public void Normalize()
    {
        SchemaVersion = 1;
        DataDir = string.IsNullOrWhiteSpace(DataDir) ? "data-v2" : DataDir.Trim();
        Defaults ??= new CollectorConfig();
        Defaults.Normalize();

        Autostart ??= new AutostartConfig();
        Autostart.Mode = (Autostart.Mode ?? "ask").Trim().ToLowerInvariant();
        if (Autostart.Mode is not ("ask" or "enabled" or "disabled"))
        {
            Autostart.Mode = "ask";
        }
    }
}
