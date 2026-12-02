using System.Text.Json;
using BehaviorCollector.Core.Util;
using Microsoft.Extensions.Logging;

namespace BehaviorCollector.Core.Config;

/// <summary>
/// 程序级 config.json 的加载与保存。它只负责“默认实例”和默认值，不决定已经运行的实例。
/// 旧格式（根级 storage/collectors/autostart）会在读取时迁移到 ProgramConfig 内存模型。
/// </summary>
public sealed class ProgramConfigService
{
    private readonly ILogger<ProgramConfigService>? _logger;
    private readonly object _gate = new();
    private ProgramConfig _current = new();

    public string ConfigPath { get; }
    public string ProgramDirectory { get; }
    public ProgramConfig Current => Volatile.Read(ref _current);

    public ProgramConfigService(string configPath, ILogger<ProgramConfigService>? logger = null)
    {
        if (string.IsNullOrWhiteSpace(configPath))
        {
            throw new ArgumentException("程序级配置路径不能为空", nameof(configPath));
        }

        ConfigPath = Path.GetFullPath(configPath);
        ProgramDirectory = Path.GetDirectoryName(ConfigPath)
                           ?? throw new ArgumentException("程序级配置路径没有父目录", nameof(configPath));
        _logger = logger;
    }

    public ProgramConfig Load()
    {
        ProgramConfig config;
        if (File.Exists(ConfigPath))
        {
            try
            {
                config = ReadConfig(ConfigPath);
            }
            catch (Exception ex)
            {
                _logger?.LogError(ex, "程序级配置无效：{Path}", ConfigPath);
                // 程序级配置是默认实例的唯一来源，损坏时不能静默猜一个目录。
                throw new InvalidOperationException($"程序级配置无效：{ConfigPath}", ex);
            }
        }
        else
        {
            config = new ProgramConfig();
            Normalize(config);
            WriteConfig(config);
            _logger?.LogInformation("已生成程序级默认配置：{Path}", ConfigPath);
        }

        Normalize(config);
        Volatile.Write(ref _current, config);
        return config;
    }

    /// <summary>把当前默认 dataDir 解析成绝对路径；相对路径只以程序级配置目录为基准。</summary>
    public string ResolveDataDir()
    {
        var value = Current.DataDir;
        if (string.IsNullOrWhiteSpace(value))
        {
            value = "data-v2";
        }

        value = value.Trim();
        if (!Path.IsPathFullyQualified(value))
        {
            value = Path.Combine(ProgramDirectory, value);
        }

        return Path.GetFullPath(value);
    }

    public void Save(ProgramConfig config)
    {
        Normalize(config);
        lock (_gate)
        {
            WriteConfig(config);
            Volatile.Write(ref _current, config);
        }
    }

    private static ProgramConfig ReadConfig(string path)
    {
        var json = File.ReadAllText(path);
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;
        if (root.ValueKind != JsonValueKind.Object)
        {
            throw new JsonException("程序级配置必须是 JSON 对象");
        }

        if (root.TryGetProperty("defaults", out var defaults) && defaults.ValueKind == JsonValueKind.Object)
        {
            var config = JsonSerializer.Deserialize<ProgramConfig>(json, JsonDefaults.Indented)
                         ?? new ProgramConfig();
            config.Defaults ??= new CollectorConfig();
            return config;
        }

        // 旧格式：根级就是 CollectorConfig，storage.dataDir 与 autostart 也在根级。
        var legacy = JsonSerializer.Deserialize<CollectorConfig>(json, JsonDefaults.Indented)
                     ?? new CollectorConfig();
        var result = new ProgramConfig { Defaults = legacy };

        if (root.TryGetProperty("dataDir", out var dataDir) && dataDir.ValueKind == JsonValueKind.String)
        {
            result.DataDir = dataDir.GetString() ?? result.DataDir;
        }
        else if (root.TryGetProperty("storage", out var storage) &&
                 storage.ValueKind == JsonValueKind.Object &&
                 storage.TryGetProperty("dataDir", out var legacyDataDir) &&
                 legacyDataDir.ValueKind == JsonValueKind.String)
        {
            result.DataDir = legacyDataDir.GetString() ?? result.DataDir;
        }

        if (root.TryGetProperty("autostart", out var autostart) && autostart.ValueKind == JsonValueKind.Object)
        {
            result.Autostart = autostart.Deserialize<AutostartConfig>(JsonDefaults.Indented) ?? new AutostartConfig();
        }

        return result;
    }

    private void WriteConfig(ProgramConfig config)
    {
        Directory.CreateDirectory(ProgramDirectory);
        var temp = ConfigPath + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(config, JsonDefaults.Indented));
        File.Move(temp, ConfigPath, overwrite: true);
    }

    private static void Normalize(ProgramConfig config)
    {
        config.Normalize();
    }
}
