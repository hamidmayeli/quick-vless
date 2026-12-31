using System.Collections.Concurrent;
using API.Services.Xray;

namespace API.Tests.Fakes;

/// <summary>Stands in for Xray confirming a restart. Confirms at once unless told otherwise.</summary>
internal sealed class FakeRestartMonitor : IXrayRestartMonitor
{
    public Func<string, bool> Confirm { get; set; } = _ => true;
    public Func<string, Task<bool>>? Wait { get; set; }
    public ConcurrentQueue<string> WaitedFor { get; } = new();
    public TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    public bool IsEnabled => true;

    public Task<bool> WaitForAsync(string structureHash, CancellationToken ct = default)
    {
        WaitedFor.Enqueue(structureHash);
        Entered.TrySetResult();
        return Wait?.Invoke(structureHash) ?? Task.FromResult(Confirm(structureHash));
    }
}
