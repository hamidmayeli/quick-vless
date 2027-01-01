namespace API.Services.SystemInfo;

/// <summary>
/// Host resources at one moment. CPU and network cover the <see cref="Seconds"/> before it;
/// they are null when they couldn't be measured.
/// </summary>
public readonly record struct SystemSample(
    long Time,
    double Seconds,
    double? CpuPercent,
    long MemoryUsed,
    long MemoryTotal,
    long DiskUsed,
    long DiskTotal,
    long? ReceivedBytes,
    long? SentBytes);
