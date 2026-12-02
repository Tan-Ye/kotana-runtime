namespace BehaviorCollector.App.Commands;

/// <summary>
/// 全局 --data-dir 提取。它只认显式参数；相对路径和缺失值都在这里直接报错，
/// 绝不从 cwd、安装目录或注册表回退。
/// </summary>
internal static class CliArguments
{
    public static bool TryExtractDataDir(
        string[] args,
        out string[] remaining,
        out string? dataDir,
        out string? error)
    {
        var rest = new List<string>(args.Length);
        dataDir = null;
        error = null;

        for (var i = 0; i < args.Length; i++)
        {
            var arg = args[i];
            if (string.Equals(arg, "--data-dir", StringComparison.OrdinalIgnoreCase))
            {
                if (i + 1 >= args.Length)
                {
                    error = "--data-dir 需要一个绝对路径";
                    remaining = [];
                    return false;
                }

                dataDir = args[++i];
            }
            else if (arg.StartsWith("--data-dir=", StringComparison.OrdinalIgnoreCase))
            {
                dataDir = arg["--data-dir=".Length..];
            }
            else
            {
                rest.Add(arg);
                continue;
            }

            if (string.IsNullOrWhiteSpace(dataDir))
            {
                error = "--data-dir 需要一个绝对路径";
                remaining = [];
                return false;
            }
        }

        remaining = rest.ToArray();
        if (dataDir is null)
        {
            return true;
        }

        if (!Path.IsPathFullyQualified(dataDir))
        {
            error = $"--data-dir 必须是绝对路径：{dataDir}";
            return false;
        }

        dataDir = Path.GetFullPath(dataDir);
        return true;
    }
}
