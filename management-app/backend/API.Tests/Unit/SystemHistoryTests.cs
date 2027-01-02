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

    private static List<SystemSample> All(SystemHistory history) => history.Between(0, long.MaxValue);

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
        Assert.Equal(samples, All(restarted));
        // "Current" means measured now, not before the restart.
        Assert.Null(restarted.Latest);
    }

    [Fact]
    public void OldFilesAreRemoved_OtherFilesAreNot()
    {
        var history = Create(days: 2);
        for (var day = 4; day >= 0; day--) history.Add(Sample(Midnight - day * Day));
        File.WriteAllText(Path.Combine(_dir, "notes.csv"), "mine");
        RunUntil(history, Midnight, Midnight + Day);

        // Two days of history touch three calendar days.
        Assert.Equal(["20260909.csv", "20260910.csv", "20260911.csv", "notes.csv"], Files());
    }

    [Fact]
    public void Memory_IsLimited()
    {
        var history = Create(days: 1);
        for (var i = 0; i < 12_000; i++) history.Add(Sample(Midnight + i * 15));
        Assert.Equal(2 * 5_760, All(history).Count);
    }

    [Fact]
    public void AClockThatJumps_DoesNotCostTheHistory()
    {
        var history = Create(days: 2);
        history.Add(Sample(Midnight - Day));
        history.Add(Sample(Midnight));
        history.Add(Sample(Midnight + 30 * Day));
        history.Add(Sample(Midnight + 15));

        Assert.Equal([Midnight - Day, Midnight, Midnight + 15], history.Between(0, Midnight + 15).Select(s => s.Time));
        var restarted = Create(days: 2);
        restarted.Load(Midnight + 60);
        Assert.Equal(3, restarted.Between(0, Midnight + 15).Count);
    }

    [Theory]
    [InlineData(1, 1)]
    [InlineData(2, 8)]
    public void FilesFromAWrongClock_DoNotPushOutTheHistory(int days, int futureFiles)
    {
        Directory.CreateDirectory(_dir);
        for (var day = days; day >= 0; day--) WriteFullDay(Midnight - day * Day);
        for (var day = 1; day <= futureFiles; day++) WriteFullDay(Midnight + (20 + day) * Day);

        var history = Create(days);
        var now = Midnight + Day - 15;
        history.Load(now);
        history.Add(Sample(Midnight + Day));
        var kept = history.Between(Midnight + Day - days * Day, Midnight + Day).Count;
        RunUntil(history, Midnight + Day, Midnight + Day + 2 * 3_600);

        // The new sample takes the place of the oldest one, which is past the period anyway.
        Assert.Equal(days * 5_760 + 1, kept);
        Assert.Equal(days + 1 + Math.Min(futureFiles, days + 1), Files().Length);
    }

    [Fact]
    public void StartingWithAClockThatIsBehind_LeavesNoGapOnceItIsCorrected()
    {
        Directory.CreateDirectory(_dir);
        for (var day = 2; day >= 0; day--) WriteFullDay(Midnight - day * Day);

        // The newest day looks like a future file, so it is the first to go when memory is full.
        var history = Create(days: 2);
        var behind = Midnight - Day + 36_000;
        history.Load(behind);
        for (var i = 1; i <= 10; i++) history.Add(Sample(behind + i * 15));
        Assert.Equal(5_750, history.Between(Midnight, Midnight + Day - 15).Count);

        history.Add(Sample(Midnight + Day));

        Assert.Equal(5_761, history.Between(Midnight, Midnight + Day).Count);
        Assert.Equal(Midnight + Day, history.Latest?.Time);
    }

    [Fact]
    public void AClockThatKeepsJumpingAhead_DoesNotCostTheHistoryInMemory()
    {
        Directory.CreateDirectory(_dir);
        for (var day = 2; day >= 0; day--) WriteFullDay(Midnight - day * Day);
        var history = Create(days: 2);
        var now = Midnight + Day - 15;
        history.Load(now);

        for (var jump = 1; jump <= 3; jump++)
        {
            history.Add(Sample(now + jump * 30 * Day));
            history.Add(Sample(now + jump * 15));
        }

        Assert.Equal(2 * 5_760 + 3, history.Between(Midnight - Day, now + 45).Count);
    }

    [Fact]
    public void AJumpAhead_KeepsSamplesThatCouldNotBeWritten()
    {
        var history = Create();
        history.Load(Midnight);
        // A folder in the place of the file makes the write fail.
        var blocked = Path.Combine(_dir, "20260910.csv");
        Directory.CreateDirectory(blocked);
        Assert.ThrowsAny<Exception>(() => history.Add(Sample(Midnight + 15)));
        Directory.Delete(blocked);

        history.Add(Sample(Midnight + 7_200));

        Assert.Equal([Midnight + 15, Midnight + 7_200], All(history).Select(s => s.Time));
    }

    [Fact]
    public void Load_KeepsTheOtherDaysWhenOneFileCannotBeRead()
    {
        Directory.CreateDirectory(_dir);
        for (var day = 2; day >= 0; day--) WriteFullDay(Midnight - day * Day);
        var history = Create();

        using (File.Open(Path.Combine(_dir, "20260909.csv"), FileMode.Open, FileAccess.ReadWrite, FileShare.None))
            // Still reported, so that it ends up in the log.
            Assert.ThrowsAny<IOException>(() => history.Load(Midnight + Day - 15));

        Assert.Equal(2 * 5_760, All(history).Count);
    }

    [Fact]
    public void AClockThatBrieflyRunsAhead_DoesNotCostAnyFiles()
    {
        Directory.CreateDirectory(_dir);
        for (var day = 2; day >= 0; day--) WriteFullDay(Midnight - day * Day);
        var real = Files();
        var history = Create(days: 2);
        var now = Midnight + Day - 7_200;
        history.Load(now);

        for (var jump = 1; jump <= 5; jump++)
        {
            history.Add(Sample(now + jump * 30 * Day));
            history.Add(Sample(now + jump * 15));
        }
        // Also when the app starts while the clock is ahead.
        history = Create(days: 2);
        history.Load(now + 300 * Day);
        history.Add(Sample(now + 300 * Day + 15));
        history.Add(Sample(now + 90));

        Assert.Equal(real, Files().Intersect(real));
        // Once the clock is right again, the extra files don't pile up.
        RunUntil(history, now + 90, now + 90 + 3_600);
        Assert.Equal(real, Files().Intersect(real));
        Assert.Equal(3 + 3, Files().Length);
    }

    [Fact]
    public void LeftoverFutureFiles_AreNotMistakenForHistoryAfterAShortJump()
    {
        Directory.CreateDirectory(_dir);
        for (var day = 2; day >= 0; day--) WriteFullDay(Midnight - day * Day);
        for (var day = 20; day <= 22; day++) WriteFullDay(Midnight + day * Day);
        var history = Create(days: 2);
        var now = Midnight + Day - 15;
        history.Load(now);

        // Past the leftover files, which now look like the newest days.
        history.Add(Sample(now + 60 * Day));
        history.Add(Sample(now + 15));

        Assert.Equal(2 * 5_760 + 1, history.Between(Midnight - Day, now + 15).Count);
    }

    /// <summary>A clock that runs normally, with a sample every half hour.</summary>
    private static void RunUntil(SystemHistory history, long from, long to)
    {
        for (var time = from + 1_800; time <= to; time += 1_800) history.Add(Sample(time));
    }

    private void WriteFullDay(long from) => File.WriteAllLines(
        Path.Combine(_dir, DateTimeOffset.FromUnixTimeSeconds(from).ToString("yyyyMMdd", CultureInfo.InvariantCulture) + ".csv"),
        Enumerable.Range(0, 5_760).Select(i => SystemHistory.Format(Sample(from + i * 15))));

    [Fact]
    public void WhenWritingFails_OldFilesAreStillRemovedAndTheSampleIsKept()
    {
        var history = Create(days: 1);
        history.Add(Sample(Midnight - 2 * Day));
        history.Add(Sample(Midnight - Day));
        RunUntil(history, Midnight - Day, Midnight - 3_600);
        var samples = All(history).Count;
        // A folder in the place of the next file makes the write fail.
        Directory.CreateDirectory(Path.Combine(_dir, "20260910.csv"));

        Assert.ThrowsAny<Exception>(() => history.Add(Sample(Midnight)));
        Assert.Equal(["20260909.csv"], Files());
        Assert.Equal(samples + 1, All(history).Count);
    }

    [Fact]
    public void Add_RecreatesADeletedFolder()
    {
        var history = Create();
        history.Add(Sample(Midnight));
        Directory.Delete(_dir, recursive: true);
        history.Add(Sample(Midnight + 15) with { DiskUsed = null, DiskTotal = null });

        var restarted = Create();
        restarted.Load(Midnight + 60);
        Assert.Null(Assert.Single(All(restarted)).DiskUsed);
    }

    [Fact]
    public void Load_SkipsDamagedLines()
    {
        Directory.CreateDirectory(_dir);
        File.WriteAllLines(Path.Combine(_dir, "20260910.csv"),
            ["", "1788998400,15,1", "x,15,1,1,1,1,1,1,1", "1788998415,,1,1,1,1,1,1,1", SystemHistory.Format(Sample(Midnight + 30))]);

        var history = Create();
        history.Load(Midnight + 60);
        Assert.Equal([Midnight + 30], All(history).Select(s => s.Time));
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
