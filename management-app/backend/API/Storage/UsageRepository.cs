using API.Models;
using System.Globalization;

namespace API.Storage;

public sealed class UsageRepository
{
    private readonly string _dir;
    // Appends, clean-up and imports all change the folder; only one may at a time.
    private readonly SemaphoreSlim _lock = new(1, 1);

    // Next to the live folder, so swapping them is a rename on the same volume.
    private string FullDir => Path.TrimEndingDirectorySeparator(Path.GetFullPath(_dir));
    private string StagingDir => FullDir + ".importing";
    private string PreviousDir => FullDir + ".previous";

    public UsageRepository(IConfiguration config)
    {
        _dir = config["Storage:UsageHistoryDir"] ?? "/data/usage_history";
        // An import that was cut off between its two renames left the only copy here.
        if (!Directory.Exists(FullDir) && Directory.Exists(PreviousDir)) Directory.Move(PreviousDir, FullDir);
    }

    public async Task AppendAsync(UsageRecord record)
    {
        var fileDate = DateTime.TryParse(record.Date, CultureInfo.InvariantCulture,
            DateTimeStyles.RoundtripKind, out var parsedDate)
            ? parsedDate.ToString("yyyyMMdd", CultureInfo.InvariantCulture)
            : record.Date;
        var file = Path.Combine(_dir, $"{fileDate}.csv");
        var line = $"{record.UserId},{record.Date},{record.Uplink},{record.Downlink},{record.Total}";
        await _lock.WaitAsync();
        try
        {
            Directory.CreateDirectory(_dir);
            await File.AppendAllTextAsync(file, line + Environment.NewLine);
        }
        finally { _lock.Release(); }
    }

    public async Task<List<UsageRecord>> GetAllAsync()
    {
        var records = new List<UsageRecord>();
        await ReadFilesAsync(async files =>
        {
            foreach (var file in files)
            {
                var lines = await File.ReadAllLinesAsync(file);
                foreach (var line in lines)
                {
                    var parts = line.Split(',');
                    if (parts.Length < 5) continue;
                    records.Add(new UsageRecord
                    {
                        UserId = parts[0],
                        Date = parts[1],
                        Uplink = long.TryParse(parts[2], out var up) ? up : 0,
                        Downlink = long.TryParse(parts[3], out var down) ? down : 0,
                        Total = long.TryParse(parts[4], out var total) ? total : 0,
                    });
                }
            }
        });
        return records;
    }

    /// <summary>Runs <paramref name="read"/> with the paths of every usage file, oldest first, while nothing changes them.</summary>
    public async Task ReadFilesAsync(Func<IReadOnlyList<string>, Task> read)
    {
        await _lock.WaitAsync();
        try
        {
            await read(Directory.Exists(_dir) ? Directory.GetFiles(_dir, "*.csv").OrderBy(f => f).ToList() : []);
        }
        finally { _lock.Release(); }
    }

    /// <summary>Creates the empty folder an import fills before <see cref="SwapInStagedAsync"/>.</summary>
    public string CreateStagingDirectory() => Directory.CreateDirectory(StagingDir).FullName;

    /// <summary>Makes the staged folder the live one, keeping the previous one for <see cref="SwapBackAsync"/>.</summary>
    public Task SwapInStagedAsync() => SwapAsync(StagingDir, PreviousDir);

    /// <summary>Undoes <see cref="SwapInStagedAsync"/>.</summary>
    public Task SwapBackAsync() => SwapAsync(PreviousDir, StagingDir);

    /// <summary>Deletes a staged folder, if any.</summary>
    public void DiscardStaged() => DeleteIfExists(StagingDir);

    /// <summary>Deletes the history kept for <see cref="SwapBackAsync"/>, if any.</summary>
    public void DiscardPrevious() => DeleteIfExists(PreviousDir);

    private static void DeleteIfExists(string dir)
    {
        if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true);
    }

    private async Task SwapAsync(string incoming, string outgoing)
    {
        await _lock.WaitAsync();
        try
        {
            Directory.CreateDirectory(FullDir);
            Directory.Move(FullDir, outgoing);
            try
            {
                Directory.Move(incoming, FullDir);
            }
            catch
            {
                Directory.Move(outgoing, FullDir);
                throw;
            }
        }
        finally { _lock.Release(); }
    }

    public async Task<Dictionary<string, long>> GetCumulativeTotalsByUserAsync()
    {
        var records = await GetAllAsync();
        return records
            .GroupBy(r => r.UserId)
            .ToDictionary(g => g.Key, g => g.Sum(r => r.Total));
    }

    public void CleanUp()
    {
        _lock.Wait();
        try
        {
            var files = Directory.GetFiles(_dir, "*.csv");
            var threshold = DateTime.UtcNow.AddDays(-30);
            foreach (var file in files)
            {
                var fileName = Path.GetFileNameWithoutExtension(file);
                if (DateTime.TryParseExact(fileName, "yyyyMMdd", CultureInfo.InvariantCulture,
                    DateTimeStyles.None, out var fileDate) && fileDate < threshold)
                {
                    File.Delete(file);
                }
            }
        }
        finally { _lock.Release(); }
    }
}
