using System.Globalization;
using API.Services.SystemInfo;
using Microsoft.Extensions.Configuration;

namespace API.Tests.Unit;

public sealed class SystemHistoryTests : IDisposable
{
    private const long Day = 86_400;
    // 2026-09-10 00:00 UTC
    private const long Midnight = 1_788_998_400;
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "easy-xray-history-" + Guid.NewGuid());

    public void Dispose()
    {
        if (Directory.Exists(_dir)) Directory.Delete(_dir, recursive: true);
    }

    private SystemHistory Create(int days = 7) => new(new SystemInfoOptions { HistoryDir = _dir, HistoryDays = days });

    private static SystemSample Sample(long time, double? cpu = 12.5, long? net = 100) =>
        new(time, 15, cpu, 1, 2, 3, 4, net, net);

    private string[] Files() => Directory.GetFiles(_dir).Select(f => Path.GetFileName(f)!).Order(StringComparer.Ordinal).ToArray();

    [Fact]
    public void Add_WritesOneFilePerDay_AndLoadRestoresThem()
    {
        var history = Create();
        SystemSample[] samples = [Sample(Midnight - 15), Sample(Midnight, cpu: null, net: null)];
        foreach (var sample in samples) history.Add(sample);

        Assert.Equal(["20260909.csv", "20260910.csv"], Files());
        var restarted = Create();
        restarted.Load(Midnight + 60);
        Assert.Equal(samples, restarted.Since(0));
        // "Current" means measured now, not before the restart.
        Assert.Null(restarted.Latest);
    }

    [Fact]
    public void OldSamplesAndFilesAreRemoved_OtherFilesAreNot()
    {
        var history = Create(days: 2);
        history.Add(Sample(Midnight - 3 * Day));
        File.WriteAllText(Path.Combine(_dir, "notes.csv"), "mine");
        history.Add(Sample(Midnight - Day));
        history.Add(Sample(Midnight));

        Assert.Equal([Midnight - Day, Midnight], history.Since(0).Select(s => s.Time));
        Assert.Equal(["20260909.csv", "20260910.csv", "notes.csv"], Files());
    }

    [Fact]
    public void Load_SkipsDamagedLines()
    {
        Directory.CreateDirectory(_dir);
        File.WriteAllLines(Path.Combine(_dir, "20260910.csv"),
            ["", "1788998400,15,1", "x,15,1,1,1,1,1,1,1", "1788998415,,1,1,1,1,1,1,1", SystemHistory.Format(Sample(Midnight + 30))]);

        var history = Create();
        history.Load(Midnight + 60);
        Assert.Equal([Midnight + 30], history.Since(0).Select(s => s.Time));
    }

    [Fact]
    public void Format_DoesNotDependOnTheCulture()
    {
        var culture = CultureInfo.CurrentCulture;
        try
        {
            CultureInfo.CurrentCulture = new CultureInfo("de-DE");
            Assert.Equal("5,15,12.5,1,2,3,4,100,100", SystemHistory.Format(Sample(5)));
        }
        finally
        {
            CultureInfo.CurrentCulture = culture;
        }
    }

    [Theory]
    [InlineData(null, 7)]
    [InlineData("", 7)]
    [InlineData("abc", 7)]
    [InlineData("0", 1)]
    [InlineData("14", 14)]
    [InlineData("99", 30)]
    public void HistoryDays_AreLimited(string? value, int expected)
    {
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["System:HistoryDays"] = value }).Build();
        Assert.Equal(expected, SystemInfoOptions.From(config).HistoryDays);
    }
}
