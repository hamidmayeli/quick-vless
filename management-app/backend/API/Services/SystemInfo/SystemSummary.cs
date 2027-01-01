namespace API.Services.SystemInfo;

public sealed record SystemRange(string Name, int Seconds, int BucketSeconds)
{
    public int Points => (Seconds + BucketSeconds - 1) / BucketSeconds;
}

/// <summary>One chart point. Values are null where nothing was sampled, e.g. while the app was down. Network is in bytes per second.</summary>
public sealed record SystemPoint(
    long Time,
    double? CpuAvg, double? CpuMax,
    long? MemoryAvg, long? MemoryMax,
    long? DiskUsed,
    double? ReceivedAvg, double? ReceivedMax,
    double? SentAvg, double? SentMax);

/// <summary>Reduces samples to a chart-sized number of points, whatever the period.</summary>
public static class SystemSummary
{
    private const int Minute = 60, Hour = 3_600, Day = 86_400;

    private static readonly SystemRange[] Ranges =
    [
        new("15m", 15 * Minute, SystemInfoOptions.SampleSeconds),
        new("1h", Hour, Minute),
        new("6h", 6 * Hour, 5 * Minute),
        new("12h", 12 * Hour, 10 * Minute),
        new("1d", Day, 15 * Minute),
        new("3d", 3 * Day, Hour),
        new("7d", 7 * Day, 2 * Hour),
    ];

    /// <summary>The periods the kept history can fill, plus the whole history when that is longer than the last one.</summary>
    public static IReadOnlyList<SystemRange> RangesFor(int historyDays)
    {
        var ranges = Ranges.Where(r => r.Seconds <= historyDays * Day).ToList();
        if (historyDays > 7)
            ranges.Add(new SystemRange($"{historyDays}d", historyDays * Day, (historyDays * 24 + 89) / 90 * Hour));
        return ranges;
    }

    /// <summary>Start of the first point. The last point is the one <paramref name="now"/> falls in.</summary>
    public static long Start(SystemRange range, long now) =>
        now - now % range.BucketSeconds - (range.Points - 1L) * range.BucketSeconds;

    public static List<SystemPoint> Summarize(IEnumerable<SystemSample> samples, SystemRange range, long now)
    {
        var start = Start(range, now);
        var buckets = samples
            .Where(s => s.Time >= start && s.Time <= now)
            .GroupBy(s => (s.Time - start) / range.BucketSeconds)
            .ToDictionary(g => g.Key, g => g.ToList());

        var points = new List<SystemPoint>();
        for (long i = 0; i < range.Points; i++)
        {
            var time = start + i * range.BucketSeconds;
            points.Add(buckets.TryGetValue(i, out var bucket)
                ? Summarize(time, bucket)
                : new SystemPoint(time, null, null, null, null, null, null, null, null, null));
        }
        return points;
    }

    private static SystemPoint Summarize(long time, List<SystemSample> bucket)
    {
        // Weighted by duration: the first sample after a start covers only a second.
        var cpu = bucket.Where(s => s.CpuPercent is not null && s.Seconds > 0).ToList();
        var net = bucket.Where(s => s.ReceivedBytes is not null && s.SentBytes is not null && s.Seconds > 0).ToList();
        // Too short samples count in the averages, but not as peaks.
        static bool IsLongEnough(SystemSample s) => s.Seconds >= SystemInfoOptions.MinSampleSeconds;
        var cpuPeaks = cpu.Any(IsLongEnough) ? cpu.Where(IsLongEnough) : cpu;
        var netPeaks = net.Any(IsLongEnough) ? net.Where(IsLongEnough).ToList() : net;

        double? cpuAvg = cpu.Count == 0 ? null : Math.Round(cpu.Sum(s => s.CpuPercent!.Value * s.Seconds) / cpu.Sum(s => s.Seconds), 1);
        var (receivedAvg, receivedMax) = Speed(s => s.ReceivedBytes!.Value);
        var (sentAvg, sentMax) = Speed(s => s.SentBytes!.Value);
        return new SystemPoint(
            time,
            cpuAvg,
            NotBelow(cpuAvg, cpuPeaks.Max(s => s.CpuPercent)),
            (long)bucket.Average(s => (double)s.MemoryUsed),
            bucket.Max(s => s.MemoryUsed),
            bucket.Max(s => s.DiskUsed),
            receivedAvg, receivedMax, sentAvg, sentMax);

        // A short sample can lift the average above the highest remaining peak.
        static double? NotBelow(double? average, double? peak) => average > peak ? average : peak;

        (double? Average, double? Peak) Speed(Func<SystemSample, long> bytes)
        {
            if (net.Count == 0) return (null, null);
            var average = Math.Round(net.Sum(bytes) / net.Sum(s => s.Seconds));
            return (average, NotBelow(average, Math.Round(netPeaks.Max(s => bytes(s) / s.Seconds))));
        }
    }
}
