using API.Models;
using API.Services;

namespace API.Tests.Fakes;

/// <summary>Records the user changes sent to the running Xray, and which users it has.</summary>
internal sealed class FakeXrayClient : IXrayClient
{
    public List<(string Op, string Secret, string Tag, string Flow)> Calls { get; } = [];
    public HashSet<string> Secrets { get; } = [];

    /// <summary>What Xray answers. It only changes its users when this is <see cref="XrayResult.Done"/>.</summary>
    public XrayResult Result { get; set; } = XrayResult.Done;

    public Task<XrayResult> AddUserAsync(User user, string tag, string flow) =>
        Record("add", user.Secret, tag, flow, () => Secrets.Add(user.Secret));

    public Task<XrayResult> RemoveUserAsync(string userId, string secret, string tag) =>
        Record("remove", secret, tag, "", () => Secrets.Remove(secret));

    public Task<bool> ProbeAsync() => Task.FromResult(true);

    private Task<XrayResult> Record(string op, string secret, string tag, string flow, Action change)
    {
        lock (Calls)
        {
            Calls.Add((op, secret, tag, flow));
            if (Result == XrayResult.Done) change();
        }
        return Task.FromResult(Result);
    }
}
