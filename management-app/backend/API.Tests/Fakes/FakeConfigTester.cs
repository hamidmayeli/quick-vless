using API.Services.Xray;

namespace API.Tests.Fakes;

/// <summary>Stands in for <c>xray run -test</c>. Accepts every config unless told otherwise.</summary>
internal sealed class FakeConfigTester : IXrayConfigTester
{
    public XrayConfigTestResult Result { get; set; } = new(true, null);
    public int Calls { get; private set; }

    public Task<XrayConfigTestResult> TestAsync(string configPath, CancellationToken ct = default)
    {
        Assert.True(File.Exists(configPath));
        // xray picks the config format from the extension; anything else fails with "Failed to get format".
        Assert.EndsWith(".json", configPath);
        Calls++;
        return Task.FromResult(Result);
    }
}
