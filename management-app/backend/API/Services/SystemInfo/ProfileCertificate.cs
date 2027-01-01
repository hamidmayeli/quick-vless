using System.Security.Cryptography.X509Certificates;
using System.Text.Json.Nodes;
using API.Services.Xray;

namespace API.Services.SystemInfo;

/// <param name="ExpiresAt">Null when the certificate couldn't be read.</param>
public sealed record CertificateStatus(DateTimeOffset? ExpiresAt);

public static class ProfileCertificate
{
    /// <summary>The certificate the profile uses, or the first one to expire. Null when it uses none, like REALITY.</summary>
    public static CertificateStatus? Find(XrayProfile? profile)
    {
        var paths = CertificateFiles(profile?.Config).Distinct().ToList();
        if (paths.Count == 0) return null;
        var dates = paths.Select(ReadExpiry).ToList();
        return new CertificateStatus(dates.Contains(null) ? null : dates.Min());
    }

    private static IEnumerable<string> CertificateFiles(JsonNode? node) => node switch
    {
        JsonObject obj => obj.SelectMany(p =>
            p.Key == "certificateFile" && p.Value is JsonValue value && value.TryGetValue<string>(out var path)
                ? [path]
                : CertificateFiles(p.Value)),
        JsonArray array => array.SelectMany(CertificateFiles),
        _ => [],
    };

    private static DateTimeOffset? ReadExpiry(string path)
    {
        try
        {
            using var certificate = X509Certificate2.CreateFromPem(File.ReadAllText(path));
            return new DateTimeOffset(certificate.NotAfter);
        }
        catch (Exception)
        {
            return null;
        }
    }
}
