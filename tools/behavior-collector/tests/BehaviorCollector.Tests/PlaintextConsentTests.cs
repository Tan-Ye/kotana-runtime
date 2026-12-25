using BehaviorCollector.Core;
using BehaviorCollector.Core.Privacy;

namespace BehaviorCollector.Tests;

public sealed class PlaintextConsentTests : IDisposable
{
    private readonly string _root;
    private readonly AppPaths _paths;

    public PlaintextConsentTests()
    {
        _root = Path.Combine(Path.GetTempPath(), "bc-consent-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(_root);
        _paths = AppPaths.Create(_root, "data");
        _paths.EnsureDirectories();
    }

    public void Dispose()
    {
        try
        {
            Directory.Delete(_root, recursive: true);
        }
        catch (IOException)
        {
        }
    }

    [Fact]
    public void IsEnabled_RequiresBothConfigAndMarker()
    {
        Assert.False(PlaintextConsent.IsEnabled(false, false));
        Assert.False(PlaintextConsent.IsEnabled(true, false));
        Assert.False(PlaintextConsent.IsEnabled(false, true));
        Assert.True(PlaintextConsent.IsEnabled(true, true));
    }

    [Fact]
    public void Grant_And_Revoke_ManageMarkerFile()
    {
        Assert.False(PlaintextConsent.HasMarker(_paths));

        PlaintextConsent.Grant(_paths);
        Assert.True(PlaintextConsent.HasMarker(_paths));
        Assert.True(PlaintextConsent.IsEnabled(true, PlaintextConsent.HasMarker(_paths)));
        Assert.NotEmpty(File.ReadAllText(PlaintextConsent.MarkerPath(_paths)));

        PlaintextConsent.Revoke(_paths);
        Assert.False(PlaintextConsent.HasMarker(_paths));

        // 重复撤销不应抛错。
        PlaintextConsent.Revoke(_paths);
    }
}
