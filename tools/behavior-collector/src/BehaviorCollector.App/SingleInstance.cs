namespace BehaviorCollector.App;

/// <summary>跨平台单实例文件锁：在数据目录下持有 daemon.lock 独占锁。</summary>
internal sealed class SingleInstance : IDisposable
{
    private readonly FileStream? _lockStream;

    public bool IsOwner { get; }

    public SingleInstance(string dataDirectory)
    {
        Directory.CreateDirectory(dataDirectory);
        var lockPath = Path.Combine(dataDirectory, "daemon.lock");
        try
        {
            _lockStream = new FileStream(
                lockPath,
                FileMode.OpenOrCreate,
                FileAccess.ReadWrite,
                FileShare.None);
            _lockStream.SetLength(0);
            using var writer = new StreamWriter(_lockStream, leaveOpen: true);
            writer.Write(Environment.ProcessId);
            writer.Flush();
            IsOwner = true;
        }
        catch (IOException)
        {
            _lockStream?.Dispose();
            _lockStream = null;
            IsOwner = false;
        }
        catch (UnauthorizedAccessException)
        {
            _lockStream?.Dispose();
            _lockStream = null;
            IsOwner = false;
        }
    }

    public static bool IsRunning(string dataDirectory)
    {
        var lockPath = Path.Combine(dataDirectory, "daemon.lock");
        if (!File.Exists(lockPath))
        {
            return false;
        }

        try
        {
            using var stream = new FileStream(
                lockPath,
                FileMode.Open,
                FileAccess.ReadWrite,
                FileShare.None);
            return false;
        }
        catch (IOException)
        {
            return true;
        }
        catch (UnauthorizedAccessException)
        {
            return true;
        }
    }

    public void Dispose()
    {
        _lockStream?.Dispose();
    }
}
