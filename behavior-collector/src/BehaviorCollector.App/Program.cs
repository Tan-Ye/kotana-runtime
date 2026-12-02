using System.Text.Json;
using BehaviorCollector.App.Commands;
using BehaviorCollector.Collectors;
using BehaviorCollector.Collectors.Browser;
using BehaviorCollector.Collectors.Privacy;
using BehaviorCollector.Core;
using BehaviorCollector.Core.Browser;
using BehaviorCollector.Core.Config;
using BehaviorCollector.Core.Diagnostics;
using BehaviorCollector.Core.Events;
using BehaviorCollector.Core.Models;
using BehaviorCollector.Core.Privacy;
using BehaviorCollector.Core.Storage;
using BehaviorCollector.Core.Trajectory;
using BehaviorCollector.Core.Util;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Serilog;
using ILogger = Microsoft.Extensions.Logging.ILogger;

namespace BehaviorCollector.App;

internal static class Program
{
    private static int Main(string[] args)
    {
        if (IsBrowserHost(args))
        {
            return RunBrowserHost(args);
        }

        ConsoleBootstrap.AttachToParent();

        if (!CliArguments.TryExtractDataDir(args, out var rest, out var cliDataDir, out var dataDirError))
        {
            Console.Error.WriteLine(dataDirError);
            return 2;
        }

        var mode = rest.FirstOrDefault()?.ToLowerInvariant();
        if (mode is "--help" or "-h")
        {
            PrintHelp();
            return 0;
        }

        try
        {
            var program = new ProgramConfigService(AppPaths.FindProgramConfigPath());
            program.Load();

            var dataDir = cliDataDir ?? program.ResolveDataDir();
            var dataDirSource = cliDataDir is null ? "program" : "cli";
            var commandArgs = rest.Skip(1).ToArray();

            return mode switch
            {
                null => RunDaemon(program, dataDir, dataDirSource),
                "--status" => StatusCommand.Run(dataDir, dataDirSource, program.Current.Defaults),
                "--pause" => ControlCommand.Run("pause", dataDir, program.Current.Defaults),
                "--resume" => ControlCommand.Run("resume", dataDir, program.Current.Defaults),
                "--toggle-pause" => ControlCommand.Run("toggle_pause", dataDir, program.Current.Defaults),
                "--quit" => ControlCommand.Run("quit", dataDir, program.Current.Defaults),
                "export" or "--export" => ExportCommand.Run(commandArgs, dataDir, program.Current.Defaults),
                "query" or "--query" => QueryCommand.Run(commandArgs, dataDir, program.Current.Defaults),
                "stats" or "--stats" => QueryCommand.RunStats(commandArgs, dataDir, program.Current.Defaults),
                "--enable-plaintext" => SetPlaintextConsent(true, dataDir, program),
                "--disable-plaintext" => SetPlaintextConsent(false, dataDir, program),
                "--autostart" => SetAutostart(program, dataDir, commandArgs),
                "--register-browser-host" => RegisterBrowserHost(dataDir),
                _ => UnknownCommand(mode),
            };
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"BehaviorCollector 启动失败：{ex.Message}");
            return 1;
        }
    }

    private static bool IsBrowserHost(string[] args)
    {
        if (args.Any(a => string.Equals(a, "--browser-host", StringComparison.OrdinalIgnoreCase)))
        {
            return true;
        }

        return args.Length > 0 &&
               args[0].StartsWith("chrome-extension://", StringComparison.OrdinalIgnoreCase);
    }

    private static int UnknownCommand(string mode)
    {
        Console.Error.WriteLine($"未知命令：{mode}。使用 --help 查看用法。");
        return 2;
    }

    private static int SetPlaintextConsent(bool enable, string dataDir, ProgramConfigService program)
    {
        var paths = new AppPaths(dataDir);
        paths.EnsureDirectories();

        using var config = new ConfigService(paths.InstanceConfigPath, program.Current.Defaults);
        config.Load();

        if (enable)
        {
            PlaintextConsent.Grant(paths);
        }
        else
        {
            PlaintextConsent.Revoke(paths);
        }

        var updated = config.Current;
        updated.Privacy.PlaintextKeys = enable;
        config.Save(updated);

        Console.WriteLine(enable
            ? $"已确认记录明文按键。实例配置已同步为 privacy.plaintextKeys=true。\n运行中的服务会在下次配置热更新时生效（无需重启）。\n确认标记：{PlaintextConsent.MarkerPath(paths)}"
            : $"已撤销明文按键记录授权，实例配置已同步为 privacy.plaintextKeys=false。\n确认标记：{PlaintextConsent.MarkerPath(paths)}（已删除）");
        return 0;
    }

    private static int SetAutostart(ProgramConfigService program, string dataDir, string[] args)
    {
        if (args.Length != 1 ||
            args[0] is not ("enable" or "disable"))
        {
            Console.Error.WriteLine("用法：BehaviorCollector --autostart enable|disable [--data-dir <绝对路径>]");
            return 2;
        }

        var mode = args[0] == "enable" ? "enabled" : "disabled";
        program.Current.Autostart.Mode = mode;
        program.Save(program.Current);
        Autostart.TryApply(program.Current.Autostart, AppBootstrap.LaunchCommand(dataDir), Console.WriteLine);
        Console.WriteLine(mode == "enabled"
            ? "开机自启已开启。"
            : "开机自启已关闭。");
        return 0;
    }

    private static int RegisterBrowserHost(string dataDir)
    {
        var paths = new AppPaths(dataDir);
        var manifestPath = NativeHostRegistration.Register(
            paths,
            AppBootstrap.HostExecutablePath(),
            Console.WriteLine);
        Console.WriteLine($"Chrome Native Messaging manifest：{manifestPath}");
        return 0;
    }

    private static int RunBrowserHost(string[] args)
    {
        try
        {
            if (!CliArguments.TryExtractDataDir(args, out _, out var explicitDataDir, out var dataDirError))
            {
                Console.Error.WriteLine(dataDirError);
                return 2;
            }

            var dataDir = explicitDataDir;
            if (dataDir is null)
            {
                var manifestPath = NativeHostRegistration.FindRegisteredManifestPath();
                dataDir = manifestPath is null
                    ? null
                    : NativeHostRegistration.DataDirectoryFromManifest(manifestPath);
            }

            if (dataDir is null)
            {
                Console.Error.WriteLine(
                    "browser-host 未找到已注册的数据目录；请先运行 --register-browser-host --data-dir <绝对路径>，或显式传 --data-dir。");
                return 2;
            }

            var program = new ProgramConfigService(AppPaths.FindProgramConfigPath());
            program.Load();

            var paths = new AppPaths(dataDir);
            using var config = new ConfigService(paths.InstanceConfigPath, program.Current.Defaults);
            config.Load(createIfMissing: false);
            return BrowserHostRunner.RunAsync(paths, config.Current, CancellationToken.None).GetAwaiter().GetResult();
        }
        catch (Exception ex)
        {
            // Native Messaging 的 stdout 是协议通道，诊断信息只能写 stderr，但绝不能静默吞掉。
            Console.Error.WriteLine($"BehaviorCollector browser-host 异常：{ex}");
            return 1;
        }
    }

    private static int RunDaemon(ProgramConfigService program, string dataDir, string dataDirSource)
    {
        var paths = new AppPaths(dataDir);
        paths.EnsureDirectories();

        AppBootstrap.ConfigureLogging(paths);
        using var loggerFactory = AppBootstrap.CreateLoggerFactory();
        var logger = loggerFactory.CreateLogger("BehaviorCollector");

        using var instance = new SingleInstance(paths.DataDirectory);
        if (!instance.IsOwner)
        {
            logger.LogWarning("BehaviorCollector 无头服务已在运行（数据目录 {DataDir}），本次启动退出", paths.DataDirectory);
            Log.CloseAndFlush();
            Console.Error.WriteLine("BehaviorCollector 无头服务已在运行。");
            return 1;
        }

        using var config = new ConfigService(
            paths.InstanceConfigPath,
            program.Current.Defaults,
            loggerFactory.CreateLogger<ConfigService>());
        config.Load();
        config.StartWatching();

        try
        {
            return RunDaemonCore(paths, config, dataDirSource, loggerFactory, logger);
        }
        catch (Exception ex)
        {
            logger.LogCritical(ex, "BehaviorCollector 无头服务启动失败");
            Console.Error.WriteLine($"BehaviorCollector 启动失败：{ex.Message}（详见 {paths.LogDirectory}）");
            return 1;
        }
        finally
        {
            Log.CloseAndFlush();
        }
    }

    private static int RunDaemonCore(
        AppPaths paths,
        ConfigService config,
        string dataDirSource,
        ILoggerFactory loggerFactory,
        ILogger logger)
    {
        Database.EnsureCreated(paths.DatabasePath);
        var salt = Database.GetOrCreateSalt(paths.DatabasePath);

        var bus = new EventBus();
        var pause = new PauseState();
        var plaintext = new PlaintextPolicy
        {
            Enabled = PlaintextConsent.IsEnabled(
                config.Current.Privacy.PlaintextKeys,
                PlaintextConsent.HasMarker(paths)),
        };
        if (plaintext.Enabled)
        {
            logger.LogWarning("明文按键记录已开启（配置 + 用户确认标记同时成立）");
        }
        else if (config.Current.Privacy.PlaintextKeys)
        {
            logger.LogWarning(
                "config.json 开启了明文按键记录，但缺少用户确认标记，已按关闭处理；确认请运行 BehaviorCollector --enable-plaintext");
        }

        BrowserSpoolImporter.Import(paths.DatabasePath, paths.BrowserSpoolPath, SessionInfo.Current,
            loggerFactory.CreateLogger(typeof(BrowserSpoolImporter)),
            new ExclusionMatcher(config.Current.Privacy.ExcludedApps));

        var controlPipeName = BrowserConstants.ControlPipeNameFor(paths.DataDirectory);
        var browserPipeName = BrowserConstants.BrowserPipeNameFor(paths.DataDirectory);

        var builder = Host.CreateApplicationBuilder(new HostApplicationBuilderSettings
        {
            Args = Array.Empty<string>(),
            DisableDefaults = true,
        });
        builder.Logging.ClearProviders();
        builder.Logging.AddSerilog(Log.Logger, dispose: false);
        builder.Logging.AddFilter("Microsoft.Hosting.Lifetime", LogLevel.Warning);
        builder.Services.Configure<HostOptions>(o => o.ShutdownTimeout = TimeSpan.FromSeconds(10));
        builder.Services.AddSingleton(paths);
        builder.Services.AddSingleton(config);
        builder.Services.AddSingleton(new InputHookStatusStore(paths.InputHookStatusPath));
        builder.Services.AddSingleton(bus);
        builder.Services.AddSingleton(pause);
        builder.Services.AddSingleton(plaintext);
        builder.Services.AddSingleton(new KeyHasher(salt));
        builder.Services.AddSingleton<ForegroundState>();
        builder.Services.AddSingleton<PrivacyPolicy>();
        builder.Services.AddSingleton<IdleDetector>();
        builder.Services.AddSingleton<BatchWriter>();
        builder.Services.AddSingleton<RetentionService>();
        builder.Services.AddSingleton<WindowCollector>();
        builder.Services.AddSingleton<ProcessCollector>();
        builder.Services.AddSingleton<InputCollector>();
        builder.Services.AddSingleton<ITrajectorySink>(NullTrajectorySink.Instance);
        builder.Services.AddSingleton<TrajectoryCollector>();
        builder.Services.AddSingleton(sp => new BrowserPipeServer(
            sp.GetRequiredService<EventBus>(),
            sp.GetRequiredService<ConfigService>(),
            sp.GetRequiredService<PauseState>(),
            sp.GetRequiredService<ILogger<BrowserPipeServer>>(),
            browserPipeName,
            sp.GetRequiredService<PrivacyPolicy>()));
        builder.Services.AddSingleton(sp => new ControlPipeServer(
            sp.GetRequiredService<AppPaths>(),
            sp.GetRequiredService<ConfigService>(),
            sp.GetRequiredService<EventBus>(),
            sp.GetRequiredService<PauseState>(),
            sp.GetRequiredService<BatchWriter>(),
            sp.GetRequiredService<IHostApplicationLifetime>(),
            sp.GetRequiredService<ILogger<ControlPipeServer>>(),
            controlPipeName,
            dataDirSource));
        builder.Services.AddHostedService(sp => sp.GetRequiredService<BatchWriter>());
        builder.Services.AddHostedService(sp => sp.GetRequiredService<RetentionService>());
        builder.Services.AddHostedService(sp => sp.GetRequiredService<WindowCollector>());
        builder.Services.AddHostedService(sp => sp.GetRequiredService<ProcessCollector>());
        builder.Services.AddHostedService(sp => sp.GetRequiredService<IdleDetector>());
        builder.Services.AddHostedService(sp => sp.GetRequiredService<InputCollector>());
        builder.Services.AddHostedService(sp => sp.GetRequiredService<TrajectoryCollector>());
        builder.Services.AddHostedService(sp => sp.GetRequiredService<BrowserPipeServer>());
        builder.Services.AddHostedService(sp => sp.GetRequiredService<ControlPipeServer>());

        using var host = builder.Build();
        var lifetime = host.Services.GetRequiredService<IHostApplicationLifetime>();

        config.Changed += updated =>
        {
            var plaintextEnabled = PlaintextConsent.IsEnabled(
                updated.Privacy.PlaintextKeys,
                PlaintextConsent.HasMarker(paths));
            if (plaintextEnabled != plaintext.Enabled)
            {
                plaintext.Enabled = plaintextEnabled;
                logger.LogWarning(plaintextEnabled ? "明文按键记录已开启" : "明文按键记录已关闭");
            }
        };

        pause.Changed += paused =>
        {
            bus.Emit(new EventRecord
            {
                Kind = paused ? "pause.start" : "pause.end",
                Source = "app",
                Session = SessionInfo.Current,
                Data = JsonSerializer.Serialize(new { paused }, JsonDefaults.Compact),
            });
            logger.LogInformation(paused ? "采集已暂停" : "采集已恢复");
        };

        bus.Emit(new EventRecord
        {
            Kind = "app.start",
            Source = "app",
            Session = SessionInfo.Current,
            Data = JsonSerializer.Serialize(new
            {
                version = AppBootstrap.Version,
                pid = Environment.ProcessId,
                os = Environment.OSVersion.VersionString,
                headless = true,
            }, JsonDefaults.Compact),
        });

        var shutdownRequested = 0;
        Console.CancelKeyPress += (_, e) =>
        {
            // 第一次 Ctrl+C 走优雅停机；再次按下说明停机卡住了，直接退出，
            // 让用户不必去任务管理器杀进程。
            if (Interlocked.Exchange(ref shutdownRequested, 1) == 1)
            {
                e.Cancel = false;
                return;
            }

            e.Cancel = true;
            lifetime.StopApplication();
        };

        // 停机时先补发 app.stop 再关闭总线：此时 BatchWriter 还没被停止，
        // 它会在 finally 里把这条事件和队列剩余内容一起排空。
        using var stopRegistration = lifetime.ApplicationStopping.Register(() =>
        {
            bus.Emit(new EventRecord
            {
                Kind = "app.stop",
                Source = "app",
                Session = SessionInfo.Current,
                Data = JsonSerializer.Serialize(new { reason = "exit" }, JsonDefaults.Compact),
            });
            bus.Complete();
        });

        logger.LogInformation("BehaviorCollector 无头服务已启动，数据目录 {DataDir}（来源 {Source}），控制管道 {Pipe}",
            paths.DataDirectory, dataDirSource, controlPipeName);

        host.StartAsync().GetAwaiter().GetResult();
        try
        {
            host.WaitForShutdownAsync().GetAwaiter().GetResult();
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "等待服务停止时出错");
        }

        var writer = host.Services.GetRequiredService<BatchWriter>();
        logger.LogInformation("BehaviorCollector 无头服务已退出，累计写入 {Count} 条，丢弃 {Dropped} 条，写入失败 {Errors} 条",
            writer.WrittenCount, bus.DroppedCount, writer.WriteErrorCount);
        return writer.WriteErrorCount > 0 ? 2 : 0;
    }

    private static void PrintHelp()
    {
        Console.WriteLine($"""
            BehaviorCollector {AppBootstrap.Version} (Headless Daemon)

            用法：
              BehaviorCollector [--data-dir <绝对路径>]                         启动无头采集服务（默认实例来自程序级 config.json）
              BehaviorCollector --status [--data-dir <绝对路径>]                输出实时/累计统计 JSON（含 paused 状态）
              BehaviorCollector --pause|--resume|--toggle-pause [--data-dir <绝对路径>]
              BehaviorCollector --quit [--data-dir <绝对路径>]
              BehaviorCollector --enable-plaintext|--disable-plaintext [--data-dir <绝对路径>]
              BehaviorCollector query [--data-dir <绝对路径>] --from-ms <unix-ms> --to-ms <unix-ms> [--kind <kind>] [--app <app>] [--format jsonl]
              BehaviorCollector stats [--data-dir <绝对路径>] --format json
              BehaviorCollector export [--data-dir <绝对路径>] --from <yyyy-MM-dd> --to <yyyy-MM-dd> --out <file> [--format jsonl]
              BehaviorCollector --autostart enable|disable [--data-dir <绝对路径>]
              BehaviorCollector --register-browser-host [--data-dir <绝对路径>]
              BehaviorCollector --browser-host [--data-dir <绝对路径>]          Native Messaging 模式（通常由 Chrome 调用）
              BehaviorCollector --help

            数据目录：显式 --data-dir 优先；未传时使用程序级 config.json 的 dataDir（默认 data-v2）。
            程序级配置：{AppPaths.FindProgramConfigPath()}
            控制管道：按 dataDir 派生（Windows Named Pipe / macOS & Linux UDS，NDJSON），两个实例互不串台。
            自启/Chrome 注册不再由 daemon 自动执行，分别使用 --autostart、--register-browser-host。
            """);
    }
}
