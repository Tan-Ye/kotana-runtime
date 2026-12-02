using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using BehaviorCollector.App;
using BehaviorCollector.App.Commands;
using BehaviorCollector.Core;
using BehaviorCollector.Core.Config;
using BehaviorCollector.Core.Events;
using BehaviorCollector.Core.Privacy;
using BehaviorCollector.Core.Storage;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;

namespace BehaviorCollector.Tests;

public sealed class ControlPipeServerTests
{
    [Fact]
    public async Task ReturnsInternalErrorAndKeepsServingAfterDispatchFailure()
    {
        var root = Path.Combine(Path.GetTempPath(), "bc-control-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        var paths = AppPaths.Create(root, "data");
        paths.EnsureDirectories();
        File.WriteAllText(paths.DatabasePath, "not a sqlite database");

        var config = new ConfigService(paths.InstanceConfigPath);
        config.Load();
        var bus = new EventBus();
        var pause = new PauseState();
        var writer = new BatchWriter(bus, paths, config, NullLogger<BatchWriter>.Instance);
        var lifetime = new TestHostApplicationLifetime();
        var pipeName = "bc-control-" + Guid.NewGuid().ToString("N");
        var server = new ControlPipeServer(
            paths,
            config,
            bus,
            pause,
            writer,
            lifetime,
            NullLogger<ControlPipeServer>.Instance,
            pipeName,
            "test");

        try
        {
            await server.StartAsync(CancellationToken.None);
            await using var client = await ConnectAsync(pipeName);
            using var reader = new StreamReader(client, new UTF8Encoding(false), leaveOpen: true);
            await using var commandWriter = new StreamWriter(client, new UTF8Encoding(false), leaveOpen: true)
            {
                AutoFlush = true,
            };

            await commandWriter.WriteLineAsync("{\"cmd\":\"status\"}");
            var error = await ReadLineWithTimeoutAsync(reader);
            using (var errorDoc = JsonDocument.Parse(error))
            {
                Assert.False(errorDoc.RootElement.GetProperty("ok").GetBoolean());
                Assert.Equal("internal_error", errorDoc.RootElement.GetProperty("error").GetString());
            }

            await commandWriter.WriteLineAsync("{\"cmd\":\"ping\"}");
            var pong = await ReadLineWithTimeoutAsync(reader);
            using var pongDoc = JsonDocument.Parse(pong);
            Assert.True(pongDoc.RootElement.GetProperty("ok").GetBoolean());
            Assert.True(pongDoc.RootElement.GetProperty("pong").GetBoolean());
        }
        finally
        {
            await server.StopAsync(CancellationToken.None);
            config.Dispose();
            TryDelete(root);
        }
    }

    [Fact]
    public async Task ClientStopsWaitingWhenServerDoesNotReply()
    {
        var pipeName = "bc-control-" + Guid.NewGuid().ToString("N");
        await using var server = new NamedPipeServerStream(
            pipeName,
            PipeDirection.InOut,
            1,
            PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        var accepted = server.WaitForConnectionAsync();

        var result = await Task.Run(() =>
        {
            var ok = ControlPipeClient.TrySend("ping", out var response, pipeName, timeoutMs: 250);
            return (ok, response);
        });

        await accepted.WaitAsync(TimeSpan.FromSeconds(2));
        Assert.False(result.ok);
        Assert.Null(result.response);
    }

    private static async Task<NamedPipeClientStream> ConnectAsync(string pipeName)
    {
        var client = new NamedPipeClientStream(
            ".",
            pipeName,
            PipeDirection.InOut,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        await client.ConnectAsync(2000);
        return client;
    }

    private static async Task<string> ReadLineWithTimeoutAsync(StreamReader reader)
    {
        var line = await reader.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(2));
        return line ?? throw new InvalidOperationException("控制管道提前关闭");
    }

    private static void TryDelete(string path)
    {
        try
        {
            Directory.Delete(path, recursive: true);
        }
        catch (IOException)
        {
        }
    }

    private sealed class TestHostApplicationLifetime : IHostApplicationLifetime
    {
        private readonly CancellationTokenSource _stopping = new();
        private readonly CancellationTokenSource _stopped = new();
        private readonly CancellationTokenSource _started = new();

        public CancellationToken ApplicationStarted => _started.Token;
        public CancellationToken ApplicationStopping => _stopping.Token;
        public CancellationToken ApplicationStopped => _stopped.Token;

        public void StopApplication()
        {
            if (!_stopping.IsCancellationRequested)
            {
                _stopping.Cancel();
            }
        }
    }
}
