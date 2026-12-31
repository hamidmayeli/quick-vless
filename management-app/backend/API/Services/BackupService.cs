using System.IO.Compression;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using API.Models;
using API.Services.Xray;
using API.Storage;

namespace API.Services;

public sealed record ImportResult(int Users, int Admins, int UsageFiles, string? Warning);

/// <summary>Exports users.json, admins.json, settings.json and the usage history as one zip, and restores them from such a zip.</summary>
public sealed partial class BackupService(
    IConfiguration config,
    UserRepository users,
    AdminRepository admins,
    SettingsRepository settings,
    XrayRuntime runtime)
{
    public const long MaxUploadBytes = 256L * 1024 * 1024;
    private const long MaxUnpackedBytes = 2L * 1024 * 1024 * 1024;

    private const string UsersEntry = "users.json";
    private const string AdminsEntry = "admins.json";
    private const string SettingsEntry = "settings.json";
    private const string UsageFolder = "usage_history/";

    private static readonly JsonSerializerOptions _json = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.SnakeCaseLower) },
    };

    private readonly string _adminsPath = config["Storage:AdminsPath"] ?? "/data/admins.json";
    private readonly string _usageDir = config["Storage:UsageHistoryDir"] ?? "/data/usage_history";

    [GeneratedRegex(@"^usage_history/[0-9]{8}\.csv\z")]
    private static partial Regex UsageEntry();

    /// <summary>Builds the zip in a temporary file that is deleted when the returned stream is closed.</summary>
    public async Task<Stream> ExportAsync(CancellationToken ct = default)
    {
        var output = CreateTempFile();
        try
        {
            using (var zip = new ZipArchive(output, ZipArchiveMode.Create, leaveOpen: true))
            {
                var currentAdmins = await admins.GetAllAsync();
                // A backup shouldn't hold live logins.
                foreach (var admin in currentAdmins) admin.RefreshTokens = [];

                await WriteJsonAsync(zip, UsersEntry, await users.GetAllAsync(), ct);
                await WriteJsonAsync(zip, AdminsEntry, currentAdmins, ct);
                await WriteJsonAsync(zip, SettingsEntry, await settings.GetAsync(), ct);
                foreach (var file in UsageFiles())
                {
                    var name = UsageFolder + Path.GetFileName(file);
                    if (UsageEntry().IsMatch(name)) await zip.CreateEntryFromFileAsync(file, name, ct);
                }
            }
            output.Position = 0;
            return output;
        }
        catch
        {
            await output.DisposeAsync();
            throw;
        }
    }

    /// <summary>Replaces the data with the contents of the zip. Throws <see cref="InvalidDataException"/>, before changing anything, when the zip is not a valid backup.</summary>
    public async Task<ImportResult> ImportAsync(Stream upload, CancellationToken ct = default)
    {
        await using var file = CreateTempFile();
        await upload.CopyToAsync(file, ct);
        file.Position = 0;

        using var zip = OpenZip(file);
        CheckEntries(zip);
        var newUsers = await ReadJsonAsync<List<User>>(zip, UsersEntry, ct);
        var newAdmins = await ReadJsonAsync<List<Admin>>(zip, AdminsEntry, ct);
        var newSettings = zip.GetEntry(SettingsEntry) is null ? null : await ReadJsonAsync<AppSettings>(zip, SettingsEntry, ct);
        CheckUsers(newUsers);
        CheckAdmins(newAdmins);
        if (newSettings is not null) CheckSettings(newSettings);

        var staging = Directory.CreateTempSubdirectory("easy-xray-import-");
        try
        {
            // Unpacked before anything is replaced: a damaged zip must not cost the current history.
            foreach (var entry in zip.Entries.Where(e => UsageEntry().IsMatch(e.FullName)))
                await entry.ExtractToFileAsync(Path.Combine(staging.FullName, entry.Name), ct);
            var usageFiles = staging.GetFiles();

            // From here on the import finishes even if the browser disconnects.
            var oldUsers = await users.GetAllAsync();
            await users.SaveAllAsync(newUsers);
            await ReplaceAdminsAsync(newAdmins);
            ReplaceUsage(usageFiles);
            if (newSettings is not null) await settings.UpdateAsync(s => s.DomainOverride = newSettings.DomainOverride);

            var warning = await RegenerateXrayConfigAsync(newSettings?.XrayActiveProfile, oldUsers);
            return new ImportResult(newUsers.Count, newAdmins.Count, usageFiles.Length, warning);
        }
        finally
        {
            staging.Delete(recursive: true);
        }
    }

    /// <summary>Activates the backup's profile, or the current one again. Returns a warning when that failed and the current profile was kept.</summary>
    private async Task<string?> RegenerateXrayConfigAsync(string? backupProfile, List<User> oldUsers)
    {
        string? warning = null;
        if ((backupProfile ?? runtime.SelectedProfile) is { } profile)
        {
            var result = await runtime.ActivateAsync(profile); // Also saves the profile in settings.json.
            if (result.Status != ActivationStatus.Activated)
            {
                var reason = result.Message ?? (result.Errors is { } errors ? string.Join(" ", errors) : "It does not exist on this server.");
                warning = $"The profile \"{profile}\" could not be activated: {reason}";
            }
        }

        // Activating a profile Xray already runs doesn't restart it, and a failed activation leaves the old users in the config.
        // So apply the user changes too. Read again, because a secret may have been rotated while Xray restarted.
        var before = EnabledBySecret(oldUsers);
        var after = EnabledBySecret(await users.GetAllAsync());
        foreach (var (secret, user) in before)
            if (!after.ContainsKey(secret)) await runtime.UserRemovedAsync(user);
        foreach (var (secret, user) in after)
            if (!before.ContainsKey(secret)) await runtime.UserAddedAsync(user);
        return warning;

        static Dictionary<string, User> EnabledBySecret(List<User> list) =>
            list.Where(u => u.Enabled).DistinctBy(u => u.Secret).ToDictionary(u => u.Secret);
    }

    /// <summary>Admins who are in the backup too stay signed in.</summary>
    private async Task ReplaceAdminsAsync(List<Admin> newAdmins)
    {
        var sessions = (await admins.GetAllAsync()).ToDictionary(a => a.Username, a => a.RefreshTokens, StringComparer.OrdinalIgnoreCase);
        foreach (var admin in newAdmins) admin.RefreshTokens = sessions.GetValueOrDefault(admin.Username) ?? [];

        var tempPath = _adminsPath + ".import";
        await File.WriteAllTextAsync(tempPath, JsonSerializer.Serialize(newAdmins, _json));
        File.Move(tempPath, _adminsPath, overwrite: true);
    }

    private void ReplaceUsage(FileInfo[] newFiles)
    {
        Directory.CreateDirectory(_usageDir);
        foreach (var file in UsageFiles()) File.Delete(file);
        foreach (var file in newFiles) file.MoveTo(Path.Combine(_usageDir, file.Name), overwrite: true);
    }

    private string[] UsageFiles() => Directory.Exists(_usageDir) ? Directory.GetFiles(_usageDir, "*.csv") : [];

    private static ZipArchive OpenZip(Stream file)
    {
        try
        {
            return new ZipArchive(file, ZipArchiveMode.Read, leaveOpen: true);
        }
        catch (InvalidDataException)
        {
            throw new InvalidDataException("The file is not a valid zip archive.");
        }
    }

    private static void CheckEntries(ZipArchive zip)
    {
        var names = new HashSet<string>();
        foreach (var name in zip.Entries.Select(e => e.FullName))
        {
            if (name is not (UsersEntry or AdminsEntry or SettingsEntry or UsageFolder) && !UsageEntry().IsMatch(name))
                throw new InvalidDataException($"Unexpected file in the backup: {name}");
            if (!names.Add(name)) throw new InvalidDataException($"The backup contains {name} more than once.");
        }
        if (zip.Entries.Sum(e => e.Length) > MaxUnpackedBytes) throw new InvalidDataException("The backup is too large.");
    }

    private static async Task<T> ReadJsonAsync<T>(ZipArchive zip, string name, CancellationToken ct)
    {
        var entry = zip.GetEntry(name) ?? throw new InvalidDataException($"{name} is missing from the backup.");
        await using var stream = entry.Open();
        try
        {
            if (await JsonSerializer.DeserializeAsync<T>(stream, _json, ct) is { } value) return value;
        }
        catch (JsonException)
        {
            // Reported below, without echoing parts of a file that holds secrets.
        }
        throw new InvalidDataException($"{name} is not valid.");
    }

    private static void CheckUsers(List<User> users)
    {
        var ids = new HashSet<string>(StringComparer.Ordinal);
        var secrets = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var user in users)
        {
            if (user is null) throw Bad("is not valid.");
            if (string.IsNullOrWhiteSpace(user.Id)) throw Bad("contains a user without an id.");
            // Blank names are fine: the app lets admins create them, so its own backups contain them.
            if (user.Name is null) throw Bad($"contains a user without a name ({user.Id}).");
            if (!IsXrayId(user.Secret)) throw Bad($"contains an invalid secret for user {user.Name}.");
            if (!ids.Add(user.Id)) throw Bad($"contains two users with the same id ({user.Id}).");
            if (!secrets.Add(user.Secret)) throw Bad($"contains two users with the same secret ({user.Name}).");
        }

        static InvalidDataException Bad(string problem) => new($"{UsersEntry} {problem}");
    }

    // Xray accepts a UUID, or any text of up to 30 bytes, as a VLESS id. It won't start with anything else.
    private static bool IsXrayId(string? secret) =>
        !string.IsNullOrWhiteSpace(secret)
        && (Encoding.UTF8.GetByteCount(secret) <= 30
            || Guid.TryParseExact(secret, "D", out _)
            || Guid.TryParseExact(secret, "N", out _));

    private static void CheckAdmins(List<Admin> admins)
    {
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var admin in admins)
        {
            if (admin is null) throw Bad("is not valid.");
            if (string.IsNullOrWhiteSpace(admin.Username)) throw Bad("contains an admin without a username.");
            if (!names.Add(admin.Username)) throw Bad($"contains two admins with the same username ({admin.Username}).");
            if (!admin.IsPending && !(IsBase64(admin.PasswordHash) && IsBase64(admin.PasswordSalt)))
                throw Bad($"contains an invalid password for {admin.Username}.");
        }

        // Without a password the next person to sign in would become the super admin.
        var supers = admins.Where(a => a.Role == AdminRole.SuperAdmin).ToList();
        if (supers.Count == 0 || supers.Any(a => a.IsPending)) throw Bad("must contain a super admin with a password.");

        static InvalidDataException Bad(string problem) => new($"{AdminsEntry} {problem}");
        static bool IsBase64(string? value) =>
            !string.IsNullOrEmpty(value) && Convert.TryFromBase64String(value, new byte[value.Length], out _);
    }

    private static void CheckSettings(AppSettings values)
    {
        // The app stores the override as a normalized host with an optional port.
        if (values.DomainOverride is not null
            && !(Uri.TryCreate($"https://{values.DomainOverride}", UriKind.Absolute, out var uri) && uri.Authority == values.DomainOverride))
            throw new InvalidDataException($"{SettingsEntry} contains an invalid domain override.");
    }

    private static async Task WriteJsonAsync<T>(ZipArchive zip, string name, T value, CancellationToken ct)
    {
        await using var stream = zip.CreateEntry(name).Open();
        await JsonSerializer.SerializeAsync(stream, value, _json, ct);
    }

    private static FileStream CreateTempFile()
    {
        var options = new FileStreamOptions
        {
            Mode = FileMode.CreateNew,
            Access = FileAccess.ReadWrite,
            Options = FileOptions.DeleteOnClose | FileOptions.Asynchronous,
        };
        // The file holds password hashes and VPN secrets.
        if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        return new FileStream(Path.Combine(Path.GetTempPath(), $"easy-xray-backup-{Guid.NewGuid():N}.tmp"), options);
    }
}
