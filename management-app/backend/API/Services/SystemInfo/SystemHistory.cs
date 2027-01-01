using System.Globalization;

namespace API.Services.SystemInfo;

/// <summary>Recent samples, in memory and in one CSV file per day so they survive a restart.</summary>
public sealed class SystemHistory(SystemInfoOptions options)
{
    private readonly Lock _lock = new();
    private readonly Queue<SystemSample> _samples = new();
    private SystemSample? _latest;

    public SystemSample? Latest
    {
        get { lock (_lock) return _latest; }
    }

    public void Load(long now)
    {
        Directory.CreateDirectory(options.HistoryDir);
        DeleteOldFiles(now);
        var oldest = Oldest(now);
        lock (_lock)
        {
            foreach (var file in Directory.GetFiles(options.HistoryDir, "*.csv").Order(StringComparer.Ordinal))
                foreach (var line in File.ReadLines(file))
                    if (TryParseLine(line, out var sample) && sample.Time > oldest && sample.Time <= now)
                        _samples.Enqueue(sample);
        }
    }

    /// <summary>Kept in memory even if writing the file fails, e.g. because the disk is full.</summary>
    public void Add(SystemSample sample)
    {
        bool newDay;
        lock (_lock)
        {
            newDay = _latest is { } latest && Day(latest.Time) != Day(sample.Time);
            _latest = sample;
            _samples.Enqueue(sample);
            while (_samples.TryPeek(out var first) && first.Time <= Oldest(sample.Time)) _samples.Dequeue();
        }
        Directory.CreateDirectory(options.HistoryDir);
        File.AppendAllText(Path.Combine(options.HistoryDir, $"{Day(sample.Time)}.csv"), Format(sample) + "\n");
        if (newDay) DeleteOldFiles(sample.Time);
    }

    public List<SystemSample> Since(long from)
    {
        lock (_lock) return _samples.Where(s => s.Time >= from).ToList();
    }

    private long Oldest(long now) => now - options.HistoryDays * 86_400L;

    private void DeleteOldFiles(long now)
    {
        var oldest = Day(Oldest(now));
        foreach (var file in Directory.GetFiles(options.HistoryDir, "*.csv"))
        {
            var name = Path.GetFileNameWithoutExtension(file);
            if (name.Length == 8 && name.All(char.IsAsciiDigit) && string.CompareOrdinal(name, oldest) < 0)
                File.Delete(file);
        }
    }

    private static string Day(long time) =>
        DateTimeOffset.FromUnixTimeSeconds(time).ToString("yyyyMMdd", CultureInfo.InvariantCulture);

    public static string Format(SystemSample s) => string.Create(CultureInfo.InvariantCulture,
        $"{s.Time},{s.Seconds:0.##},{s.CpuPercent:0.#},{s.MemoryUsed},{s.MemoryTotal},{s.DiskUsed},{s.DiskTotal},{s.ReceivedBytes},{s.SentBytes}");

    /// <summary>False for a line that was cut off, e.g. by a power loss.</summary>
    public static bool TryParseLine(string line, out SystemSample sample)
    {
        sample = default;
        var parts = line.Split(',');
        if (parts.Length != 9) return false;

        var numbers = new double?[9];
        for (var i = 0; i < parts.Length; i++)
        {
            if (parts[i].Length == 0 && (i is 2 or 7 or 8)) continue;
            if (!double.TryParse(parts[i], NumberStyles.Float, CultureInfo.InvariantCulture, out var number)) return false;
            numbers[i] = number;
        }
        sample = new SystemSample((long)numbers[0]!, numbers[1]!.Value, numbers[2], (long)numbers[3]!, (long)numbers[4]!,
            (long)numbers[5]!, (long)numbers[6]!, (long?)numbers[7], (long?)numbers[8]);
        return true;
    }
}
