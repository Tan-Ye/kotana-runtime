using System.Security.Cryptography;
using System.Text;

namespace BehaviorCollector.Core.Browser;

public static class BrowserConstants
{
    public const string NativeHostName = "com.behaviorcollector.browser";

    /// <summary>与 extension/chrome/manifest.json 里的 key 一一对应，改动需同步。</summary>
    public const string ExtensionId = "lnfkkjhbfaacbbpkeiepmkphniphdjie";

    /// <summary>控制管道名按 dataDir 派生，保证两个实例互不串台。</summary>
    public static string ControlPipeNameFor(string dataDirectory)
    {
        return "behaviorcollector-ctrl-" + HashDataDir(dataDirectory);
    }

    /// <summary>浏览器事件管道名同样按 dataDir 派生。</summary>
    public static string BrowserPipeNameFor(string dataDirectory)
    {
        return "behaviorcollector-browser-" + HashDataDir(dataDirectory);
    }

    private static string HashDataDir(string dataDirectory)
    {
        var normalized = Path.GetFullPath(dataDirectory);
        if (OperatingSystem.IsWindows())
        {
            normalized = normalized.ToUpperInvariant();
        }

        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(normalized));
        return Convert.ToHexString(hash)[..12].ToLowerInvariant();
    }
}
