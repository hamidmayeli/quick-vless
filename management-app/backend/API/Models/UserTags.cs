namespace API.Models;

public static class UserTags
{
    public const int MaxCount = 10;
    public const int MaxLength = 30;

    /// <summary>Without spaces around them, empty ones and duplicates. "VIP" and "vip" are the same tag.</summary>
    public static List<string> Clean(IEnumerable<string?>? tags) =>
        [.. (tags ?? []).Select(t => t?.Trim() ?? "").Where(t => t != "").Distinct(StringComparer.OrdinalIgnoreCase)];

    public static bool AreValid(IEnumerable<string?>? tags) =>
        Clean(tags) is var clean && clean.Count <= MaxCount && clean.All(t => t.Length <= MaxLength);
}
