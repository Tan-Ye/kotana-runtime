#if WINDOWS
using System.Runtime.InteropServices;
using System.Text;
#endif

namespace BehaviorCollector.App;

/// <summary>Windows 下 WinExe 的 CLI 模式仅附着到父控制台，不新建窗口。</summary>
internal static class ConsoleBootstrap
{
#if WINDOWS
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AttachConsole(int processId);
#endif

    public static void AttachToParent()
    {
#if WINDOWS
        if (Console.IsOutputRedirected)
        {
            return;
        }

        if (!AttachConsole(-1))
        {
            return;
        }

        var encoding = new UTF8Encoding(false);
        Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), encoding) { AutoFlush = true });
        Console.SetError(new StreamWriter(Console.OpenStandardError(), encoding) { AutoFlush = true });
        try
        {
            Console.OutputEncoding = encoding;
        }
        catch (IOException)
        {
        }
#endif
    }
}
