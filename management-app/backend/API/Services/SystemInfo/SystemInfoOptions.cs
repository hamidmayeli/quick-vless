namespace API.Services.SystemInfo;

public sealed record SystemInfoOptions
{
    public const int DefaultHistoryDays = 7;
    public const int MaxHistoryDays = 30;
    public const int SampleSeconds = 15;

    /// <summary>A sample over less time than this says little: one busy moment looks like a peak.</summary>
    public const int MinSampleSeconds = 5;

    public int HistoryDays { get; init; } = DefaultHistoryDays;
    public string HistoryDir { get; init; } = "/data/system_history";
    public string ProcDir { get; init; } = "/proc";

    /// <summary>The host's network counters, mounted by docker-compose.yaml. The container's own /proc only counts its own traffic.</summary>
    public string NetDevPath { get; init; } = "/host/net/dev";

    public static SystemInfoOptions From(IConfiguration config) => new()
    {
        HistoryDays = int.TryParse(config["System:HistoryDays"], out var days)
            ? Math.Clamp(days, 1, MaxHistoryDays)
            : DefaultHistoryDays,
        HistoryDir = config["Storage:SystemHistoryDir"] ?? "/data/system_history",
        ProcDir = config["System:ProcDir"] ?? "/proc",
        NetDevPath = config["System:NetDevPath"] ?? "/host/net/dev",
    };
}
