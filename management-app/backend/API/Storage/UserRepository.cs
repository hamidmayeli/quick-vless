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

    /// <summary>Replaces every user.</summary>
    public async Task SaveAllAsync(List<User> users)
    {
        await _lock.WaitAsync();
        try { await WriteAllAsync(users); }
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

    public async Task<User?> UpdateAsync(User updated)
    {
        await _lock.WaitAsync();
        try
        {
            var users = await ReadAllAsync();
            var idx = users.FindIndex(u => u.Id == updated.Id);
            if (idx < 0) return null;
            users[idx] = updated;
            await WriteAllAsync(users);
            return updated;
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

    public async Task<bool> DeleteAsync(string id)
    {
        await _lock.WaitAsync();
        try
        {
            var users = await ReadAllAsync();
            var removed = users.RemoveAll(u => u.Id == id);
            if (removed == 0) return false;
            await WriteAllAsync(users);
            return true;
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

    // Writes to a temp file and swaps it in, so a crash mid-write never leaves a truncated users.json.
    private async Task WriteAllAsync(List<User> users)
    {
        NormalizeOwners(users);
        Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
        var tempPath = _path + ".tmp";
        await using (var stream = File.Create(tempPath))
        {
            await JsonSerializer.SerializeAsync(stream, users, _json);
        }
        File.Move(tempPath, _path, overwrite: true);
    }

    private static void NormalizeOwners(IEnumerable<User> users)
    {
        foreach (var user in users)
            user.CreatedBy = NormalizeOwner(user.CreatedBy);
    }

    private static string? NormalizeOwner(string? username) => username?.ToLowerInvariant();
}
