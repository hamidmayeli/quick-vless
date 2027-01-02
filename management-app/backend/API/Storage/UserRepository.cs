using System.Text.Json;
using API.Models;

namespace API.Storage;

public sealed class UserRepository(IConfiguration config)
{
    private readonly string _path = config["Storage:UsersPath"] ?? "/data/users.json";
    private static readonly JsonSerializerOptions _json = new() { WriteIndented = true, PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower };
    private static readonly SemaphoreSlim _lock = new(1, 1);

    // Reads take the lock too: every write replaces the file, and Windows refuses to replace an open file.
    public async Task<List<User>> GetAllAsync()
    {
        await _lock.WaitAsync();
        try { return await ReadAllAsync(); }
        finally { _lock.Release(); }
    }

    /// <summary>Replaces every user. Returns the previous ones.</summary>
    public async Task<List<User>> ReplaceAllAsync(List<User> users)
    {
        await _lock.WaitAsync();
        try
        {
            var previous = await ReadAllAsync();
            await WriteAllAsync(users);
            return previous;
        }
        finally { _lock.Release(); }
    }

    public async Task<User?> GetByIdAsync(string id)
    {
        var users = await GetAllAsync();
        return users.FirstOrDefault(u => u.Id == id);
    }

    public async Task<User> AddAsync(User user)
    {
        await _lock.WaitAsync();
        try
        {
            var users = await ReadAllAsync();
            users.Add(user);
            await WriteAllAsync(users);
            return user;
        }
        finally { _lock.Release(); }
    }

    /// <summary>
    /// Changes the stored user in one step, so that two changes at the same time can't undo each other.
    /// Returns the user as stored, or null when they no longer exist.
    /// </summary>
    public async Task<User?> UpdateAsync(string id, Action<User> change)
    {
        await _lock.WaitAsync();
        try
        {
            var users = await ReadAllAsync();
            var user = users.Find(u => u.Id == id);
            if (user is null) return null;
            change(user);
            await WriteAllAsync(users);
            return user;
        }
        finally { _lock.Release(); }
    }

    /// <summary>Moves every user created by <paramref name="fromUsername"/> to <paramref name="toUsername"/>. Returns the number moved.</summary>
    public async Task<int> ReassignOwnerAsync(string fromUsername, string toUsername)
    {
        await _lock.WaitAsync();
        try
        {
            var users = await ReadAllAsync();
            var owned = users
                .Where(u => string.Equals(u.CreatedBy, fromUsername, StringComparison.OrdinalIgnoreCase))
                .ToList();
            if (owned.Count == 0) return 0;
            foreach (var user in owned) user.CreatedBy = NormalizeOwner(toUsername);
            await WriteAllAsync(users);
            return owned.Count;
        }
        finally { _lock.Release(); }
    }

    /// <summary>Returns the user as they were stored, or null when they don't exist or aren't <paramref name="allowed"/>.</summary>
    public async Task<User?> DeleteAsync(string id, Func<User, bool>? allowed = null)
    {
        await _lock.WaitAsync();
        try
        {
            var users = await ReadAllAsync();
            var user = users.Find(u => u.Id == id);
            if (user is null || allowed?.Invoke(user) == false) return null;
            users.Remove(user);
            await WriteAllAsync(users);
            return user;
        }
        finally { _lock.Release(); }
    }

    private async Task<List<User>> ReadAllAsync()
    {
        if (!File.Exists(_path)) return [];
        await using var stream = File.OpenRead(_path);
        var users = await JsonSerializer.DeserializeAsync<List<User>>(stream, _json) ?? [];
        NormalizeOwners(users);
        return users;
    }

    private Task WriteAllAsync(List<User> users)
    {
        NormalizeOwners(users);
        return AtomicFile.WriteAsync(_path, stream => JsonSerializer.SerializeAsync(stream, users, _json));
    }

    private static void NormalizeOwners(IEnumerable<User> users)
    {
        foreach (var user in users)
            user.CreatedBy = NormalizeOwner(user.CreatedBy);
    }

    private static string? NormalizeOwner(string? username) => username?.ToLowerInvariant();
}
