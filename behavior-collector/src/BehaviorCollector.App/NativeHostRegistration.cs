using System.Text.Json;
using BehaviorCollector.Core;
using BehaviorCollector.Core.Browser;
using BehaviorCollector.Core.Util;
#if WINDOWS
using Microsoft.Win32;
#endif

namespace BehaviorCollector.App;

/// <summary>
/// 写入 Chrome Native Messaging host 清单并注册到对应平台位置。
/// 扩展 ID 由 manifest.json 里的固定 key 决定，二者必须同步。
/// </summary>
internal static class NativeHostRegistration
{
#if WINDOWS
    private const string ChromeRegistryPath = @"Software\Google\Chrome\NativeMessagingHosts\";
#endif

    public static string Register(AppPaths paths, string executablePath, Action<string>? log = null)
    {
        var manifestPath = Path.Combine(paths.NativeHostDirectory, BrowserConstants.NativeHostName + ".json");
        var manifest = new
        {
            name = BrowserConstants.NativeHostName,
            description = "BehaviorCollector 浏览器行为采集宿主",
            path = executablePath,
            type = "stdio",
            allowed_origins = new[] { $"chrome-extension://{BrowserConstants.ExtensionId}/" },
        };

        var json = JsonSerializer.Serialize(manifest, JsonDefaults.Indented);
        Directory.CreateDirectory(paths.NativeHostDirectory);
        File.WriteAllText(manifestPath, json);

        try
        {
#if WINDOWS
            using var key = Registry.CurrentUser.CreateSubKey(ChromeRegistryPath + BrowserConstants.NativeHostName);
            key?.SetValue(string.Empty, manifestPath);
            log?.Invoke("Chrome Native Messaging 宿主已注册");
#else
            var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string? targetDir = null;
            if (OperatingSystem.IsMacOS())
            {
                targetDir = Path.Combine(home, "Library", "Application Support", "Google", "Chrome", "NativeMessagingHosts");
            }
            else if (OperatingSystem.IsLinux())
            {
                targetDir = Path.Combine(home, ".config", "google-chrome", "NativeMessagingHosts");
            }

            if (targetDir is not null)
            {
                Directory.CreateDirectory(targetDir);
                var hostJson = Path.Combine(targetDir, BrowserConstants.NativeHostName + ".json");
                if (File.Exists(hostJson) || Directory.Exists(hostJson))
                {
                    File.Delete(hostJson);
                }

                // 用符号链接把 Chrome 的标准位置指回 <dataDir>/native-host/...json。
                // 这样 native host 启动时可以反推出唯一的数据目录，不需要自定义 manifest 字段。
                File.CreateSymbolicLink(hostJson, manifestPath);
                log?.Invoke($"Chrome Native Messaging 宿主已注册（符号链接）：{hostJson}");
            }
#endif
        }
        catch (Exception ex)
        {
            log?.Invoke($"注册 Chrome Native Messaging 宿主失败：{ex.Message}");
        }

        return manifestPath;
    }

    /// <summary>
    /// 读取 Chrome 当前注册的 native host manifest 路径。Windows 读 HKCU；
    /// macOS/Linux 读标准位置并解析符号链接。未注册返回 null。
    /// </summary>
    public static string? FindRegisteredManifestPath()
    {
#if WINDOWS
        using var key = Registry.CurrentUser.OpenSubKey(ChromeRegistryPath + BrowserConstants.NativeHostName);
        var value = key?.GetValue(string.Empty) as string;
        return string.IsNullOrWhiteSpace(value) ? null : Path.GetFullPath(Environment.ExpandEnvironmentVariables(value));
#else
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        string? path = null;
        if (OperatingSystem.IsMacOS())
        {
            path = Path.Combine(home, "Library", "Application Support", "Google", "Chrome", "NativeMessagingHosts",
                BrowserConstants.NativeHostName + ".json");
        }
        else if (OperatingSystem.IsLinux())
        {
            path = Path.Combine(home, ".config", "google-chrome", "NativeMessagingHosts",
                BrowserConstants.NativeHostName + ".json");
        }

        if (path is null || !(File.Exists(path) || Directory.Exists(path)))
        {
            return null;
        }

        return File.ResolveLinkTarget(path, returnFinalTarget: true)?.FullName ?? path;
#endif
    }

    /// <summary>从 manifest 路径反推 dataDir：必须是 &lt;dataDir&gt;/native-host/&lt;name&gt;.json。</summary>
    public static string? DataDirectoryFromManifest(string manifestPath)
    {
        var fullPath = Path.GetFullPath(manifestPath);
        var manifestDir = Path.GetDirectoryName(fullPath);
        if (manifestDir is null ||
            !string.Equals(Path.GetFileName(manifestDir), "native-host", StringComparison.OrdinalIgnoreCase) ||
            !string.Equals(Path.GetFileName(fullPath), BrowserConstants.NativeHostName + ".json",
                StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }

        return Path.GetDirectoryName(manifestDir);
    }
}
