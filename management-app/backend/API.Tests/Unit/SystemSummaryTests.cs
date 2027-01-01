using API.Services.SystemInfo;

namespace API.Tests.Unit;

public class SystemSummaryTests
{
    private const long Now = 1_789_000_007;

    private static SystemRange Range(string name, int days = 30) => SystemSummary.RangesFor(days).Single(r => r.Name == name);

    private static SystemSample Sample(long time, double? cpu, long memory = 10, long? received = 0, double seconds = 15) =>
        new(time, seconds, cpu, memory, 100, memory, 100, received, received * 2);

    [Theory]
    [InlineData(1, "15m 1h 6h 12h 1d")]
    [InlineData(3, "15m 1h 6h 12h 1d 3d")]
    [InlineData(7, "15m 1h 6h 12h 1d 3d 7d")]
    [InlineData(30, "15m 1h 6h 12h 1d 3d 7d 30d")]
    public void RangesFor_OffersWhatTheHistoryCanFill(int days, string expected) =>
        Assert.Equal(expected, string.Join(' ', SystemSummary.RangesFor(days).Select(r => r.Name)));

    [Fact]
    public void EveryPeriod_HasAChartSizedNumberOfPoints_EndingNow()
    {
        for (var days = 1; days <= SystemInfoOptions.MaxHistoryDays; days++)
            foreach (var range in SystemSummary.RangesFor(days))
            {
                var points = SystemSummary.Summarize([], range, Now);
                Assert.InRange(points.Count, 48, 100);
                Assert.InRange(Now - points[^1].Time, 0, range.BucketSeconds - 1);
            }
    }

    [Fact]
    public void Points_HaveTheAverageAndThePeak()
    {
        var range = Range("1h");
        var start = SystemSummary.Start(range, Now);
        var points = SystemSummary.Summarize(
            [Sample(start, 10, 10, 150), Sample(start + 15, 90, 30, 1500), Sample(start + 60, 5)], range, Now);

        Assert.Equal(50, points[0].CpuAvg!.Value, 3);
        Assert.Equal(90, points[0].CpuMax);
        Assert.Equal(20, points[0].MemoryAvg);
        Assert.Equal(30, points[0].MemoryMax);
        Assert.Equal(55, points[0].ReceivedAvg!.Value, 3);
        Assert.Equal(100, points[0].ReceivedMax!.Value, 3);
        Assert.Equal(200, points[0].SentMax!.Value, 3);
        Assert.Equal(5, points[1].CpuAvg);
        Assert.Null(points[2].CpuAvg);
    }

    [Fact]
    public void Averages_AreWeightedByDuration()
    {
        var range = Range("1h");
        var start = SystemSummary.Start(range, Now);
        var points = SystemSummary.Summarize([Sample(start, 100, seconds: 1), Sample(start + 15, 0, seconds: 9)], range, Now);
        Assert.Equal(10, points[0].CpuAvg!.Value, 3);
    }

    [Fact]
    public void VeryShortSamples_AreNotPeaks_UnlessThereIsNothingElse()
    {
        var range = Range("1h");
        var start = SystemSummary.Start(range, Now);
        var points = SystemSummary.Summarize(
            [
                Sample(start, 100, received: 9000, seconds: 1), Sample(start + 15, 20, received: 150),
                Sample(start + 60, 70, received: 50, seconds: 1),
                Sample(start + 120, 100, received: 900, seconds: 1), Sample(start + 135, 10, received: 15), Sample(start + 150, 60, received: 1500),
            ],
            range, Now);
        // (100·1 + 20·15) / 16: the peak is never below the average.
        Assert.Equal(25, points[0].CpuAvg);
        Assert.Equal(25, points[0].CpuMax);
        Assert.Equal(572, points[0].ReceivedAvg);
        Assert.Equal(572, points[0].ReceivedMax);
        Assert.Equal(70, points[1].CpuMax);
        Assert.Equal(50, points[1].ReceivedMax);
        Assert.Equal(60, points[2].CpuMax);
        Assert.Equal(100, points[2].ReceivedMax);
    }

    [Theory]
    [InlineData(60_000, 75_000)] // on time
    [InlineData(60_020, 75_000)] // the usual small delay
    [InlineData(59_999, 75_000)] // fired early: the sample for 60 was just taken
    [InlineData(56_000, 75_000)] // started shortly before 60
    [InlineData(50_000, 60_000)]
    public void NextSample_IsOnTheQuarterMinute_AndNeverTooSoon(long now, long expected) =>
        Assert.Equal(expected, SystemSamplerService.NextSample(now));

    [Fact]
    public void UnmeasuredCpuAndNetwork_StayEmpty()
    {
        var range = Range("15m");
        var start = SystemSummary.Start(range, Now);
        var point = SystemSummary.Summarize([Sample(start, null, 10, null)], range, Now)[0];
        Assert.Null(point.CpuAvg);
        Assert.Null(point.CpuMax);
        Assert.Null(point.ReceivedAvg);
        Assert.Null(point.SentMax);
        Assert.Equal(10, point.MemoryAvg);
    }
}
