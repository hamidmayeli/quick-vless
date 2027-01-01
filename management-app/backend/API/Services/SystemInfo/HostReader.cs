using System.Diagnostics;
using System.Globalization;
using System.Text.RegularExpressions;

namespace API.Services.SystemInfo;

public readonly record struct CpuTimes(long Busy, long Total);
public readonly record struct NetCounters(long Received, long Sent);
public sealed record HostStatus(long UptimeSeconds, int Cores, double Load);

/// <summary>Reads the host's resources. /proc isn't separated per container, except for the network.</summary>
public sealed partial class HostReader(SystemInfoOptions options)
{
    private CpuTimes? _cpu;
    private Dictionary<string, NetCounters>? _net;
    private long _readAt;

    // Loopback, and interfaces whose traffic also passes through a real one: counting both would count it twice.
    [GeneratedRegex(@"^(lo$|veth|docker|podman|br-|br\d|bridge|vmbr|virbr|lxc|lxd|incus|vlan|tun|tap|wg|awg|warp|cloudflarewarp|nordlynx|zt|ppp|bond|team|dummy|ifb|cni|flannel|cali|tailscale|sit|ip6tnl|gre)|\.", RegexOptions.IgnoreCase)]
    private static partial Regex VirtualInterface();

    public bool NetworkAvailable => File.Exists(options.NetDevPath);

    /// <summary>
    /// Measures CPU and network since the previous call. Call it once to set the starting point;
    /// that first sample has neither.
    /// </summary>
    public SystemSample Read(long time)
    {
        var (memoryUsed, memoryTotal) = ParseMemory(File.ReadAllText(Proc("meminfo")));
        var cpu = ParseCpu(File.ReadAllText(Proc("stat")));
        var net = NetworkAvailable ? ParseNetwork(File.ReadAllText(options.NetDevPath)) : null;
        var (diskUsed, diskTotal) = ReadDisk();

        var now = Stopwatch.GetTimestamp();
        var seconds = _cpu is null ? 0 : Stopwatch.GetElapsedTime(_readAt, now).TotalSeconds;
        var percent = _cpu is { } before ? CpuPercent(before, cpu) : null;
        var traffic = _net is not null && net is { Count: > 0 } ? Traffic(_net, net) : (NetCounters?)null;
        (_cpu, _net, _readAt) = (cpu, net, now);

        return new SystemSample(time, seconds, percent, memoryUsed, memoryTotal, diskUsed, diskTotal,
            traffic?.Received, traffic?.Sent);
    }

    /// <summary>Null when the folder is missing, which must not cost the other readings.</summary>
    private (long? Used, long? Total) ReadDisk()
    {
        try
        {
            var disk = new DriveInfo(options.HistoryDir);
            var total = disk.TotalSize;
            return (total - disk.TotalFreeSpace, total);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return (null, null);
        }
    }

    public HostStatus ReadStatus()
    {
        static double First(string text) => double.Parse(text.Split(' ', 2)[0], CultureInfo.InvariantCulture);
        return new HostStatus(
            (long)First(File.ReadAllText(Proc("uptime"))),
            // Not Environment.ProcessorCount, which follows the container's CPU limit.
            File.ReadLines(Proc("stat")).Count(line => line.StartsWith("cpu", StringComparison.Ordinal) && char.IsAsciiDigit(line[3])),
            First(File.ReadAllText(Proc("loadavg"))));
    }

    public static (long Used, long Total) ParseMemory(string meminfo)
    {
        long Value(string key)
        {
            var line = meminfo.Split('\n').FirstOrDefault(l => l.StartsWith(key + ":", StringComparison.Ordinal))
                ?? throw new InvalidDataException($"{key} is missing from meminfo.");
            return long.Parse(line.Split(' ', StringSplitOptions.RemoveEmptyEntries)[1], CultureInfo.InvariantCulture) * 1024;
        }
        // Not MemFree: it leaves out the cache, which Linux gives back when programs need it.
        var total = Value("MemTotal");
        return (total - Value("MemAvailable"), total);
    }

    public static CpuTimes ParseCpu(string stat)
    {
        // cpu user nice system idle iowait irq softirq steal guest guest_nice — guest time is already in user.
        var times = stat.Split('\n')[0].Split(' ', StringSplitOptions.RemoveEmptyEntries)
            .Skip(1).Take(8).Select(v => long.Parse(v, CultureInfo.InvariantCulture)).ToArray();
        var total = times.Sum();
        return new CpuTimes(total - times[3] - times[4], total);
    }

    public static double? CpuPercent(CpuTimes before, CpuTimes after)
    {
        var total = after.Total - before.Total;
        return total <= 0 ? null : Math.Clamp(100.0 * (after.Busy - before.Busy) / total, 0, 100);
    }

    public static Dictionary<string, NetCounters> ParseNetwork(string netDev)
    {
        var counters = new Dictionary<string, NetCounters>();
        foreach (var line in netDev.Split('\n'))
        {
            var colon = line.IndexOf(':');
            if (colon < 0) continue;
            var name = line[..colon].Trim();
            if (VirtualInterface().IsMatch(name)) continue;
            var values = line[(colon + 1)..].Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (values.Length < 9) continue;
            counters[name] = new NetCounters(
                long.Parse(values[0], CultureInfo.InvariantCulture), long.Parse(values[8], CultureInfo.InvariantCulture));
        }
        // Azure's fast path: enP… carries part of the traffic that eth0 already counts.
        if (counters.ContainsKey("eth0"))
            foreach (var name in counters.Keys.Where(n => n.StartsWith("enP", StringComparison.Ordinal)).ToList())
                counters.Remove(name);
        return counters;
    }

    /// <summary>Bytes since the previous reading. An interface that is new or started over counts from the next reading.</summary>
    public static NetCounters Traffic(Dictionary<string, NetCounters> before, Dictionary<string, NetCounters> after)
    {
        long received = 0, sent = 0;
        foreach (var (name, current) in after)
        {
            if (!before.TryGetValue(name, out var previous)
                || current.Received < previous.Received || current.Sent < previous.Sent) continue;
            received += current.Received - previous.Received;
            sent += current.Sent - previous.Sent;
        }
        return new NetCounters(received, sent);
    }

    private string Proc(string file) => Path.Combine(options.ProcDir, file);
}
