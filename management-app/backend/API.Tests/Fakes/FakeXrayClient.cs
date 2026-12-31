using API.Models;
using API.Services;

namespace API.Tests.Fakes;

/// <summary>Records the user changes sent to the running Xray.</summary>
internal sealed class FakeXrayClient : IXrayClient
{
    public List<(string Op, string Secret, string Tag, string Flow)> Calls { get; } = [];

    public Task<bool> AddUserAsync(User user, string tag, string flow)
    {
        lock (Calls) Calls.Add(("add", user.Secret, tag, flow));
        return Task.FromResult(true);
    }

    public Task<bool> RemoveUserAsync(string userId, string secret, string tag)
    {
        lock (Calls) Calls.Add(("remove", secret, tag, ""));
        return Task.FromResult(true);
    }

    public Task<bool> ProbeAsync() => Task.FromResult(true);
}
