using System.Reflection;
using BehaviorCollector.Core;
using BehaviorCollector.Core.Config;
using Microsoft.Extensions.Logging;
using Serilog;
using Serilog.Extensions.Logging;

namespace BehaviorCollector.App;

internal static class AppBootstrap
{
    public const string Version = "0.3.0";

    public static void ConfigureLogging(AppPaths paths)
    {
        Log.Logger = new LoggerConfiguration()
            .MinimumLevel.Information()
            .WriteTo.File(
                Path.Combine(paths.LogDirectory, "collector-.log"),
                rollingInterval: RollingInterval.Day,
                retainedFileCountLimit: 7,
                shared: true,
                outputTemplate: "{Timestamp:yyyy-MM-dd HH:mm:ss.fff} [{Level:u3}] {Message:lj}{NewLine}{Exception}")
            .CreateLogger();
    }

    public static ILoggerFactory CreateLoggerFactory()
    {
        return LoggerFactory.Create(builder => builder.AddSerilog(Log.Logger, dispose: false));
    }

    /// <summary>开机自启的完整启动命令（含引号与 --data-dir）。</summary>
    public static string LaunchCommand(string dataDir)
    {
        if (string.IsNullOrWhiteSpace(dataDir) || !Path.IsPathFullyQualified(dataDir))
        {
            throw new ArgumentException($"启动命令需要绝对数据目录：{dataDir}", nameof(dataDir));
        }

        var processPath = Environment.ProcessPath;
        var entryAssembly = Assembly.GetEntryAssembly()?.Location;
        var dataDirArg = $"--data-dir \"{Path.GetFullPath(dataDir)}\"";

        if (!string.IsNullOrEmpty(processPath) &&
            Path.GetFileNameWithoutExtension(processPath).Equals("dotnet", StringComparison.OrdinalIgnoreCase) &&
            !string.IsNullOrEmpty(entryAssembly))
        {
            return $"\"{processPath}\" \"{entryAssembly}\" {dataDirArg}";
        }

        if (!string.IsNullOrEmpty(processPath))
        {
            return $"\"{processPath}\" {dataDirArg}";
        }

        var exeName = OperatingSystem.IsWindows() ? "BehaviorCollector.exe" : "BehaviorCollector";
        return $"\"{Path.Combine(AppContext.BaseDirectory, exeName)}\" {dataDirArg}";
    }

    /// <summary>Native Messaging 宿主的可执行文件路径：manifest 的 path 不支持参数，固定用 apphost。</summary>
    public static string HostExecutablePath()
    {
        var exeName = OperatingSystem.IsWindows() ? "BehaviorCollector.exe" : "BehaviorCollector";
        var appHost = Path.Combine(AppContext.BaseDirectory, exeName);
        return File.Exists(appHost) ? appHost : Environment.ProcessPath ?? appHost;
    }
}
