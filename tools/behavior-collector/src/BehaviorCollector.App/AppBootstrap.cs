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

    /// <summary>Native Messaging 宿主的可执行文件路径：manifest 的 path 不支持参数，固定用 apphost。</summary>
    public static string HostExecutablePath()
    {
        var exeName = OperatingSystem.IsWindows() ? "BehaviorCollector.exe" : "BehaviorCollector";
        var appHost = Path.Combine(AppContext.BaseDirectory, exeName);
        return File.Exists(appHost) ? appHost : Environment.ProcessPath ?? appHost;
    }
}
