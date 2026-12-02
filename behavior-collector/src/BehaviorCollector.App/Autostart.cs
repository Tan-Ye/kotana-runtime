using BehaviorCollector.Core.Config;
#if WINDOWS
using Microsoft.Win32;
#endif

namespace BehaviorCollector.App;

/// <summary>跨平台开机自启：Windows 写 HKCU Run，macOS 写 LaunchAgent，Linux 写 XDG autostart。</summary>
internal static class Autostart
{
#if WINDOWS
    private const string RunKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string ValueName = "BehaviorCollector";
#endif

    /// <summary>
    /// 显式执行自启配置；失败直接抛出，由调用方给出非零退出码。
    /// daemon 启动路径不再调用本方法。
    /// </summary>
    /// <param name="launchCommand">完整启动命令，已包含引号与参数。</param>
    public static void TryApply(AutostartConfig config, string launchCommand, Action<string>? log = null)
    {
        if (string.Equals(config.Mode, "ask", StringComparison.OrdinalIgnoreCase))
        {
            log?.Invoke("autostart.mode 为 ask，未做任何修改；请显式使用 --autostart enable|disable");
            return;
        }

#if WINDOWS
        ApplyWindows(config, launchCommand, log);
#else
        if (OperatingSystem.IsMacOS())
        {
            ApplyMacOs(config, launchCommand, log);
        }
        else if (OperatingSystem.IsLinux())
        {
            ApplyLinux(config, launchCommand, log);
        }
#endif
    }

#if WINDOWS
    private static void ApplyWindows(AutostartConfig config, string launchCommand, Action<string>? log)
    {
        using var key = Registry.CurrentUser.OpenSubKey(RunKeyPath, writable: true)
                        ?? Registry.CurrentUser.CreateSubKey(RunKeyPath);
        if (key is null)
        {
            return;
        }

        switch (config.Mode)
        {
            case "enabled":
                if (!string.Equals(key.GetValue(ValueName) as string, launchCommand, StringComparison.OrdinalIgnoreCase))
                {
                    key.SetValue(ValueName, launchCommand);
                    log?.Invoke("已开启开机自启");
                }
                break;
            case "disabled":
                if (key.GetValue(ValueName) is not null)
                {
                    key.DeleteValue(ValueName, throwOnMissingValue: false);
                    log?.Invoke("已关闭开机自启");
                }
                break;
        }
    }
#else
    private static void ApplyMacOs(AutostartConfig config, string launchCommand, Action<string>? log)
    {
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var plistPath = Path.Combine(home, "Library", "LaunchAgents", "com.behaviorcollector.daemon.plist");
        switch (config.Mode)
        {
            case "enabled":
                Directory.CreateDirectory(Path.GetDirectoryName(plistPath)!);
                var escaped = System.Security.SecurityElement.Escape(launchCommand) ?? launchCommand;
                var content = $"""
                    <?xml version="1.0" encoding="UTF-8"?>
                    <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
                    <plist version="1.0">
                    <dict>
                      <key>Label</key>
                      <string>com.behaviorcollector.daemon</string>
                      <key>ProgramArguments</key>
                      <array>
                        <string>/bin/sh</string>
                        <string>-c</string>
                        <string>{escaped}</string>
                      </array>
                      <key>RunAtLoad</key>
                      <true/>
                    </dict>
                    </plist>
                    """;
                File.WriteAllText(plistPath, content);
                log?.Invoke($"已写入 macOS LaunchAgent：{plistPath}");
                break;
            case "disabled":
                if (File.Exists(plistPath))
                {
                    File.Delete(plistPath);
                    log?.Invoke("已移除 macOS LaunchAgent");
                }
                break;
        }
    }

    private static void ApplyLinux(AutostartConfig config, string launchCommand, Action<string>? log)
    {
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var desktopPath = Path.Combine(home, ".config", "autostart", "behaviorcollector.desktop");
        switch (config.Mode)
        {
            case "enabled":
                Directory.CreateDirectory(Path.GetDirectoryName(desktopPath)!);
                var content = $"""
                    [Desktop Entry]
                    Type=Application
                    Name=BehaviorCollector
                    Exec={launchCommand}
                    Hidden=false
                    NoDisplay=true
                    X-GNOME-Autostart-enabled=true
                    """;
                File.WriteAllText(desktopPath, content);
                log?.Invoke($"已写入 Linux autostart：{desktopPath}");
                break;
            case "disabled":
                if (File.Exists(desktopPath))
                {
                    File.Delete(desktopPath);
                    log?.Invoke("已移除 Linux autostart");
                }
                break;
        }
    }
#endif
}
