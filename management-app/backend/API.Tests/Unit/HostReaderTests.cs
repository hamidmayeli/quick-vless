using API.Services.SystemInfo;

namespace API.Tests.Unit;

public sealed class HostReaderTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("easy-xray-host-").FullName;

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    private void Write(string name, string text) => File.WriteAllText(Path.Combine(_dir, name), text);

    private HostReader CreateReader() => new(new SystemInfoOptions
    {
        ProcDir = _dir,
        HistoryDir = _dir,
        NetDevPath = Path.Combine(_dir, "net_dev"),
    });

    private void WriteHost(string cpu, string? net)
    {
        Write("meminfo", "MemTotal:        2000 kB\nMemFree:          100 kB\nMemAvailable:    1500 kB\n");
        Write("stat", $"cpu  {cpu}\ncpu0 1 1 1 1 1 1 1 1 0 0\ncpu1 1 1 1 1 1 1 1 1 0 0\nintr 5\n");
        if (net is not null) Write("net_dev", net);
    }

    private static string NetDev(params (string Name, long Received, long Sent)[] interfaces) =>
        "Inter-|   Receive                          |  Transmit\n face |bytes packets|bytes packets\n"
        + string.Concat(interfaces.Select(i => $"{i.Name,6}: {i.Received} 1 0 0 0 0 0 0 {i.Sent} 1 0 0 0 0 0 0\n"));

    [Fact]
    public void Read_MeasuresCpuAndNetworkSinceThePreviousReading()
    {
        WriteHost("100 0 100 800 0 0 0 0 50 0", NetDev(("eth0", 1000, 2000)));
        var reader = CreateReader();
        var first = reader.Read(1);
        Assert.Null(first.CpuPercent);
        Assert.Null(first.ReceivedBytes);

        // 100 more in total: 20 user, 5 steal, 70 idle, 5 iowait.
        WriteHost("120 0 100 870 5 0 0 5 60 0", NetDev(("eth0", 1500, 2700)));
        var second = reader.Read(2);

        Assert.Equal(25, second.CpuPercent!.Value, 3);
        Assert.Equal(500, second.ReceivedBytes);
        Assert.Equal(700, second.SentBytes);
        Assert.Equal(500 * 1024, second.MemoryUsed);
        Assert.Equal(2000 * 1024, second.MemoryTotal);
        Assert.InRange(second.DiskUsed!.Value, 1, second.DiskTotal!.Value);
    }

    [Fact]
    public void Read_WithoutTheNetworkMount_LeavesOnlyTheNetworkOut()
    {
        WriteHost("100 0 100 800 0 0 0 0 0 0", null);
        var reader = CreateReader();
        reader.Read(1);
        WriteHost("150 0 100 850 0 0 0 0 0 0", null);
        var sample = reader.Read(2);

        Assert.False(reader.NetworkAvailable);
        Assert.Null(sample.ReceivedBytes);
        Assert.Equal(50, sample.CpuPercent!.Value, 3);
    }

    [Fact]
    public void ParseNetwork_CountsOnlyRealInterfaces()
    {
        var counters = HostReader.ParseNetwork(NetDev(
            ("lo", 1, 1), ("eth0", 2, 2), ("ens3", 3, 3), ("enp1s0", 4, 4), ("venet0", 5, 5), ("docker0", 6, 6),
            ("br-1a2b3c", 7, 7), ("veth12ab", 8, 8), ("wg0", 9, 9), ("tun0", 10, 10), ("eth0.100", 11, 11), ("bond0", 12, 12),
            ("CloudflareWARP", 13, 13), ("warp", 14, 14), ("awg0", 15, 15), ("nordlynx", 16, 16), ("podman0", 17, 17),
            ("incusbr0", 18, 18), ("vlan100", 19, 19), ("bridge0", 20, 20), ("ztabc123", 21, 21), ("enP1s1", 22, 22)));

        Assert.Equal(["enp1s0", "ens3", "eth0", "venet0"], counters.Keys.Order(StringComparer.Ordinal));
    }

    [Fact]
    public void ParseNetwork_KeepsPciDomainNames_WithoutAnEth0ThatIncludesThem() =>
        Assert.Equal(["enP2p1s0"], HostReader.ParseNetwork(NetDev(("enP2p1s0", 1, 1))).Keys);

    [Fact]
    public void Read_WithoutTheHistoryFolder_LeavesOnlyTheDiskOut()
    {
        WriteHost("1 1 1 1 1 1 1 1 0 0", null);
        var reader = new HostReader(new SystemInfoOptions { ProcDir = _dir, HistoryDir = Path.Combine(_dir, "missing") });
        var sample = reader.Read(1);
        Assert.Null(sample.DiskUsed);
        Assert.Null(sample.DiskTotal);
        Assert.Equal(2000 * 1024, sample.MemoryTotal);
    }

    [Fact]
    public void Traffic_IgnoresCountersThatStartedOverAndNewInterfaces()
    {
        var before = new Dictionary<string, NetCounters> { ["eth0"] = new(5000, 5000), ["eth1"] = new(100, 100) };
        var after = new Dictionary<string, NetCounters> { ["eth0"] = new(10, 10), ["eth1"] = new(150, 130), ["eth2"] = new(9999, 9999) };

        Assert.Equal(new NetCounters(50, 30), HostReader.Traffic(before, after));
    }

    [Fact]
    public void ReadStatus_ReadsUptimeCoresAndLoad()
    {
        WriteHost("1 1 1 1 1 1 1 1 0 0", null);
        Write("uptime", "3542400.55 100.0\n");
        Write("loadavg", "0.31 0.20 0.10 1/100 42\n");

        Assert.Equal(new HostStatus(3542400, 2, 0.31), CreateReader().ReadStatus());
    }
}
