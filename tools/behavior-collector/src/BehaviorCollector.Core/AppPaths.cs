namespace BehaviorCollector.Core;

/// <summary>
/// 一个实例的运行时路径。DataDirectory 必须由调用方显式给出绝对路径；
/// 这里的路径只用于存储、日志和 native host 清单，不负责找程序级配置。
/// </summary>
public sealed class AppPaths
{
    public string DataDirectory { get; }
    public string InstanceConfigPath => Path.Combine(DataDirectory, "config.json");
    public string DatabasePath => Path.Combine(DataDirectory, "events.db");
    public string LogDirectory => Path.Combine(DataDirectory, "logs");
    public string NativeHostDirectory => Path.Combine(DataDirectory, "native-host");
    public string BrowserSpoolPath => Path.Combine(DataDirectory, "browser-spool.jsonl");
    public string InputHookStatusPath => Path.Combine(DataDirectory, "input-hook-status.json");

    public AppPaths(string dataDirectory)
    {
        if (string.IsNullOrWhiteSpace(dataDirectory))
        {
            throw new ArgumentException("数据目录不能为空", nameof(dataDirectory));
        }

        if (!Path.IsPathFullyQualified(dataDirectory))
        {
            throw new ArgumentException($"数据目录必须是绝对路径：{dataDirectory}", nameof(dataDirectory));
        }

        DataDirectory = Path.GetFullPath(dataDirectory);
    }

    /// <summary>程序级配置的位置：开发时仓库根，发布后 exe 同目录。只用于程序配置，不用于实例 dataDir。</summary>
    public static string FindRoot()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        for (var i = 0; i < 10 && dir is not null; i++, dir = dir.Parent)
        {
            if (File.Exists(Path.Combine(dir.FullName, "BehaviorCollector.slnx")))
            {
                return dir.FullName;
            }
        }

        return AppContext.BaseDirectory;
    }

    public static string FindProgramConfigPath()
    {
        return Path.Combine(FindRoot(), "config.json");
    }

    public static AppPaths Create(string dataDirectory)
    {
        return new AppPaths(dataDirectory);
    }

    /// <summary>仅保留给已有测试/工具构造临时实例；生产路径必须通过绝对 dataDir。</summary>
    public static AppPaths Create(string rootDirectory, string configuredDataDir)
    {
        var dataDir = Path.IsPathRooted(configuredDataDir)
            ? configuredDataDir
            : Path.Combine(rootDirectory, configuredDataDir);
        return new AppPaths(Path.GetFullPath(dataDir));
    }

    public void EnsureDirectories()
    {
        Directory.CreateDirectory(DataDirectory);
        Directory.CreateDirectory(LogDirectory);
        Directory.CreateDirectory(NativeHostDirectory);
    }
}
