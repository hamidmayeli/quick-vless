using System.Globalization;

namespace API.Services.SystemInfo;

/// <summary>
/// Recent samples, in memory and in one CSV file per day so they survive a restart. Old ones are removed
/// by number, not by age, so that a wrong clock can't make the whole history look old.
/// </summary>
public sealed class SystemHistory(SystemInfoOptions options)
{
    private const int SamplesPerDay = 86_400 / SystemInfoOptions.SampleSeconds;

    /// <summary>Samples come every 15 seconds, so a step this large means that the clock was changed (or the host slept).</summary>
    private const long ClockJumpSeconds = 3_600;

    /// <summary>Old files are only removed after the clock has run this long without a jump: see <see cref="Add"/>.</summary>
    private const long SteadySeconds = 3_600;

    private readonly Lock _lock = new();
    private Queue<SystemSample> _samples = new();
    private SystemSample? _latest;
    private long _clock;
    private long _steadySince;
    private bool _reloadDue;
    private bool _cleanupDue;

    public SystemSample? Latest
    {
        get { lock (_lock) return _latest; }
    }

    public void Load(long now)
    {
        // First, so that a failing reload isn't repeated with every sample.
        _reloadDue = false;
        _clock = _steadySince = now;
        _cleanupDue = true;
        Directory.CreateDirectory(options.HistoryDir);

        // Starts with what is in memory: a reload must not lose samples that couldn't be written.
        var samples = new List<SystemSample>(_samples.Count + MaxSamples);
        samples.AddRange(_samples);
        Exception? failure = null;
        foreach (var file in DayFiles())
        {
            try
            {
                foreach (var line in File.ReadLines(file))
                    if (TryParseLine(line, out var sample)) samples.Add(sample);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                failure = ex;
            }
        }

        // Samples from after today were taken with a wrong clock. They go first, so the limit drops them first.
        var today = now / 86_400;
        samples.Sort((a, b) => (a.Time / 86_400 <= today, a.Time).CompareTo((b.Time / 86_400 <= today, b.Time)));
        // In place and without copies: a month of samples takes 20 MB.
        var loaded = new Queue<SystemSample>(Math.Min(samples.Count, MaxSamples) + 1);
        long? previous = null;
        foreach (var sample in samples)
        {
            if (sample.Time == previous) continue;
            previous = sample.Time;
            loaded.Enqueue(sample);
            if (loaded.Count > MaxSamples) loaded.Dequeue();
        }
        lock (_lock) _samples = loaded;
        if (failure is not null) throw new IOException("Part of the history could not be read", failure);
    }

    /// <summary>Kept in memory even if writing the file fails, e.g. because the disk is full.</summary>
    public void Add(SystemSample sample)
    {
        lock (_lock)
        {
            _latest = sample;
            _samples.Enqueue(sample);
            while (_samples.Count > MaxSamples) _samples.Dequeue();
        }
        if (Math.Abs(sample.Time - _clock) > ClockJumpSeconds)
        {
            // Which files are from the future depends on the clock, and so does what was kept in memory.
            _reloadDue = true;
            _steadySince = sample.Time;
        }
        _clock = sample.Time;
        Directory.CreateDirectory(options.HistoryDir);
        var file = Path.Combine(options.HistoryDir, $"{Day(sample.Time)}.csv");
        if (!File.Exists(file)) _cleanupDue = true;
        // Not right after a start or a jump: to a clock that briefly runs ahead, the real history looks old.
        if (_cleanupDue && sample.Time - _steadySince >= SteadySeconds)
        {
            _cleanupDue = false;
            // Before writing: on a full disk, this is what makes room again.
            DeleteOldFiles([.. DayFiles().Union([file])], sample.Time);
        }
        File.AppendAllText(file, Format(sample) + "\n");
        if (_reloadDue) Load(sample.Time);
    }

    public List<SystemSample> Between(long from, long to)
    {
        lock (_lock) return _samples.Where(s => s.Time >= from && s.Time <= to).ToList();
    }

    // The history starts and ends partway through a day, so it takes one day more than it covers.
    private int MaxSamples => (options.HistoryDays + 1) * SamplesPerDay;

    /// <summary>Counts files from after today separately, so they can't push out the real history.</summary>
    private void DeleteOldFiles(List<string> files, long now)
    {
        foreach (var group in files.Order(StringComparer.Ordinal).GroupBy(f => IsAfter(f, now)))
            foreach (var file in group.SkipLast(options.HistoryDays + 1)) File.Delete(file);
    }

    private static bool IsAfter(string file, long now) =>
        string.CompareOrdinal(Path.GetFileNameWithoutExtension(file), Day(now)) > 0;

    private List<string> DayFiles() => Directory.GetFiles(options.HistoryDir, "*.csv")
        .Where(f => Path.GetFileNameWithoutExtension(f) is { Length: 8 } name && name.All(char.IsAsciiDigit))
        .Order(StringComparer.Ordinal)
        .ToList();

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
            if (parts[i].Length == 0 && (i is 2 or 5 or 6 or 7 or 8)) continue;
            if (!double.TryParse(parts[i], NumberStyles.Float, CultureInfo.InvariantCulture, out var number)) return false;
            numbers[i] = number;
        }
        sample = new SystemSample((long)numbers[0]!, numbers[1]!.Value, numbers[2], (long)numbers[3]!, (long)numbers[4]!,
            (long?)numbers[5], (long?)numbers[6], (long?)numbers[7], (long?)numbers[8]);
        return true;
    }
}
