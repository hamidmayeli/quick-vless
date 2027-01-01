using System.Security.Claims;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.IdentityModel.Tokens;
using API.Auth;
using API.Endpoints;
using API.Services;
using API.Services.SystemInfo;
using API.Services.Xray;
using API.Storage;
using Scalar.AspNetCore;

var builder = WebApplication.CreateBuilder(args);

// Use snake_case for all JSON request/response serialization
builder.Services.ConfigureHttpJsonOptions(o =>
{
    o.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower;
    o.SerializerOptions.Converters.Add(new JsonStringEnumConverter(JsonNamingPolicy.SnakeCaseLower));
});

// OpenAPI / Scalar
builder.Services.AddOpenApi();

// Storage
builder.Services.AddSingleton<UserRepository>();
builder.Services.AddSingleton<AdminRepository>();
builder.Services.AddSingleton<UsageRepository>();
builder.Services.AddSingleton<RetiredSecrets>();

// Auth
builder.Services.AddSingleton<TokenService>();
builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(o =>
    {
        var secret = builder.Configuration["Jwt:Secret"] ?? throw new InvalidOperationException("Jwt:Secret required");
        var issuer = builder.Configuration["Jwt:Issuer"] ?? "easy-xray";
        o.TokenValidationParameters = new TokenValidationParameters
        {
            ValidateIssuer = true,
            ValidIssuer = issuer,
            ValidateAudience = true,
            ValidAudience = issuer,
            ValidateLifetime = true,
            ValidateIssuerSigningKey = true,
            IssuerSigningKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(secret)),
            NameClaimType = ClaimTypes.Name,
            RoleClaimType = ClaimTypes.Role,
        };
        o.Events = new JwtBearerEvents { OnTokenValidated = AdminTokenValidator.ValidateAsync };
    });
builder.Services.AddAuthorizationBuilder()
    .AddPolicy(AdminRoles.SuperAdminPolicy, p => p.RequireRole(AdminRoles.SuperAdmin));

// Xray services
builder.Services.AddSingleton(sp => XrayOptions.From(sp.GetRequiredService<IConfiguration>()));
builder.Services.AddSingleton<XrayService>();
builder.Services.AddSingleton<IXrayClient>(sp => sp.GetRequiredService<XrayService>());
builder.Services.AddSingleton<XrayProfileCatalog>();
builder.Services.AddSingleton<IXrayConfigTester, XrayBinaryConfigTester>();
builder.Services.AddSingleton<IXrayRestartMonitor, FileRestartMonitor>();
builder.Services.AddSingleton<XrayRuntime>();
builder.Services.AddSingleton<VlessUrlGenerator>();
builder.Services.AddSingleton<SettingsRepository>();
builder.Services.AddSingleton<BackupService>();

// System information
builder.Services.AddSingleton(sp => SystemInfoOptions.From(sp.GetRequiredService<IConfiguration>()));
builder.Services.AddSingleton<HostReader>();
builder.Services.AddSingleton<SystemHistory>();

// Hosted services
builder.Services.AddHostedService<XrayConfigSyncService>();
builder.Services.AddHostedService<MetricsCollectorService>();
builder.Services.AddHostedService<QuotaEnforcerService>();
builder.Services.AddHostedService<SystemSamplerService>();

var app = builder.Build();

// admins.json written before roles existed has no super admin — promote its first admin.
var promoted = await app.Services.GetRequiredService<AdminRepository>().EnsureSuperAdminAsync();
if (promoted is not null)
    app.Logger.LogInformation("Promoted existing admin {Username} to super admin", promoted);

app.MapOpenApi();
app.MapScalarApiReference();

app.UseDefaultFiles();
app.UseStaticFiles();
app.UseAuthentication();
app.UseAuthorization();

var api = app.MapGroup("/api/v1");
api.MapAuthEndpoints();
api.MapAdminsEndpoints();
api.MapUsersEndpoints();
api.MapConfigEndpoints();
api.MapUsageEndpoints();
api.MapSettingsEndpoints();
api.MapXrayEndpoints();
api.MapBackupEndpoints();
api.MapSystemEndpoints();

// SPA fallback
app.MapFallbackToFile("index.html");

app.Run();
