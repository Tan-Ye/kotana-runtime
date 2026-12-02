namespace BehaviorCollector.Core.Privacy;

/// <summary>
/// 明文按键记录的显式确认：无头模式下没有确认弹窗，因此只有「配置开启 + 用户显式确认过」才真正记录明文。
/// 确认标记保存在数据目录的 plaintext-consent 文件，由 CLI 的 --enable-plaintext 写入。
/// </summary>
public static class PlaintextConsent
{
    public const string MarkerFileName = "plaintext-consent";

    public static string MarkerPath(AppPaths paths) => Path.Combine(paths.DataDirectory, MarkerFileName);

    /// <summary>纯判定逻辑，便于单测：配置开启且存在确认标记才生效。</summary>
    public static bool IsEnabled(bool configValue, bool hasMarker) => configValue && hasMarker;

    public static bool HasMarker(AppPaths paths) => File.Exists(MarkerPath(paths));

    public static void Grant(AppPaths paths)
    {
        Directory.CreateDirectory(paths.DataDirectory);
        File.WriteAllText(MarkerPath(paths), DateTimeOffset.Now.ToString("O"));
    }

    public static void Revoke(AppPaths paths)
    {
        var path = MarkerPath(paths);
        if (File.Exists(path))
        {
            File.Delete(path);
        }
    }
}
