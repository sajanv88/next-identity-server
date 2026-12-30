using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Options;

namespace NextIdp;

/// <summary>What the parts an app added need of the settings; each builder method marks its part.</summary>
internal sealed class NextIdpParts
{
    public bool Api { get; set; }

    public bool ServiceTokens { get; set; }

    public bool SignIn { get; set; }

    public bool Webhooks { get; set; }
}

internal sealed record ResourceMetadataSettings(string Url, string Path, IReadOnlyList<string> Scopes, string? Name);

/// <summary>The settings once checked, as nextidp uses them.</summary>
internal sealed record NextIdpSettings(
    string Issuer,
    string? ClientId,
    string? ClientSecret,
    string? Resource,
    string? Audience,
    bool AcceptOwnTokens,
    ResourceMetadataSettings? ResourceMetadata,
    string? AppUrl,
    IReadOnlyList<string> Scopes)
{
    public static readonly IReadOnlyList<string> DefaultScopes = ["openid", "profile", "email", "offline_access"];

    /// <summary>RFC 9728 3.1: the well-known path goes between the host and the resource's own path.</summary>
    public const string ResourceMetadataPath = "/.well-known/oauth-protected-resource";

    private static readonly HashSet<string> LoopbackHosts = new(StringComparer.OrdinalIgnoreCase)
    {
        "localhost", "127.0.0.1", "[::1]", "::1",
    };

    public static NextIdpSettings? Resolve(NextIdpOptions options, NextIdpParts parts, List<string> problems)
    {
        var issuer = HttpUrl(options.Issuer, "Issuer (IDP_ISSUER)", options.AllowHttp == true, problems);
        var audience = AbsoluteUri(options.Audience, "Audience (IDP_AUDIENCE)", problems);
        if (parts.Api && options.Audience is null)
        {
            problems.Add("Audience (IDP_AUDIENCE) is required to check access tokens: this API's URI");
        }

        var resource = AbsoluteUri(options.Resource, "Resource (IDP_RESOURCE)", problems);
        if (parts.ServiceTokens)
        {
            if (options.ClientId is null)
            {
                problems.Add("ClientId (IDP_CLIENT_ID) is required for service tokens");
            }

            if (options.ClientSecret is null)
            {
                problems.Add("ClientSecret (IDP_CLIENT_SECRET) is required for service tokens: a confidential client");
            }
        }

        if (parts.Webhooks && options.ClientId is null)
        {
            problems.Add("ClientId (IDP_CLIENT_ID) is required for webhooks: they're addressed to it");
        }

        var appUrl = AppUrlOf(options.AppUrl, problems);
        if (parts.SignIn)
        {
            if (options.ClientId is null)
            {
                problems.Add("ClientId (IDP_CLIENT_ID) is required to sign people in");
            }

            if (options.AppUrl is null)
            {
                problems.Add("AppUrl (IDP_APP_URL) is required to sign people in: this app's origin, like https://app.example.com");
            }
        }

        var scopes = ScopesOf(options.Scopes, problems);
        var metadata = audience is null ? null : MetadataFor(options.ResourceMetadata, audience, problems);
        if (problems.Count > 0 || issuer is null)
        {
            return null;
        }

        return new NextIdpSettings(
            WithoutTrailingSlashes(issuer.OriginalString),
            options.ClientId,
            options.ClientSecret,
            resource,
            audience,
            options.AcceptOwnTokens == true,
            metadata,
            appUrl,
            scopes);
    }

    /// <summary>This app's origin and whether it's https; a misconfigured error without one.</summary>
    public (string Origin, bool Https) RequireAppUrl() =>
        AppUrl is { } origin
            ? (origin, origin.StartsWith("https://", StringComparison.Ordinal))
            : throw NextIdpException.Misconfiguration("AppUrl (IDP_APP_URL) is required to sign people in");

    /// <summary>The checked settings, or a misconfigured error naming every problem.</summary>
    public static NextIdpSettings ResolveOrThrow(NextIdpOptions options, NextIdpParts parts)
    {
        var problems = new List<string>();
        return Resolve(options, parts, problems)
            ?? throw NextIdpException.Misconfiguration(string.Join("; ", problems));
    }

    /// <summary>The client's credentials, or a misconfigured error: for service tokens and exchange.</summary>
    public (string ClientId, string ClientSecret) RequireClient() =>
        ClientId is { } id && ClientSecret is { } secret
            ? (id, secret)
            : throw NextIdpException.Misconfiguration(
                "ClientId (IDP_CLIENT_ID) and ClientSecret (IDP_CLIENT_SECRET) are required for service tokens and token exchange");

    public string RequireAudience() =>
        Audience ?? throw NextIdpException.Misconfiguration(
            "Audience (IDP_AUDIENCE) is required to check access tokens: this API's URI");

    internal static string WithoutTrailingSlashes(string value) => value.TrimEnd('/');

    private static Uri? HttpUrl(string? value, string label, bool allowHttp, List<string> problems)
    {
        if (value is null)
        {
            problems.Add($"{label} is required");
            return null;
        }

        if (!Uri.TryCreate(value, UriKind.Absolute, out var url) || (url.Scheme != Uri.UriSchemeHttps && url.Scheme != Uri.UriSchemeHttp))
        {
            problems.Add($"{label} must be an http(s) URL like https://auth.example.com");
            return null;
        }

        if (url.Query.Length > 0 || url.Fragment.Length > 0 || url.UserInfo.Length > 0)
        {
            problems.Add($"{label} must have no query, fragment or credentials");
            return null;
        }

        if (url.Scheme == Uri.UriSchemeHttp && !allowHttp && !IsLoopback(url))
        {
            problems.Add($"{label} must be https, unless it's on this machine or AllowHttp (IDP_ALLOW_HTTP) is set");
            return null;
        }

        return url;
    }

    /// <summary>An origin only: http allowed, since it's this app's own address and dev runs on it.</summary>
    private static string? AppUrlOf(string? value, List<string> problems)
    {
        if (value is null)
        {
            return null;
        }

        if (!Uri.TryCreate(value, UriKind.Absolute, out var url)
            || (url.Scheme != Uri.UriSchemeHttps && url.Scheme != Uri.UriSchemeHttp)
            || url.AbsolutePath != "/" || url.Query.Length > 0 || url.Fragment.Length > 0 || url.UserInfo.Length > 0)
        {
            problems.Add("AppUrl (IDP_APP_URL) must be an http(s) origin with no path, like https://app.example.com");
            return null;
        }

        return url.GetLeftPart(UriPartial.Authority);
    }

    private static IReadOnlyList<string> ScopesOf(IList<string>? scopes, List<string> problems)
    {
        if (scopes is null || scopes.Count == 0)
        {
            return DefaultScopes;
        }

        var list = scopes.Select(scope => scope.Trim()).Where(scope => scope.Length > 0).Distinct(StringComparer.Ordinal).ToList();
        if (list.Any(scope => scope.Any(char.IsWhiteSpace)))
        {
            problems.Add("Scopes (IDP_SCOPES) can't hold spaces within a scope");
        }

        if (!list.Contains("openid"))
        {
            problems.Add("Scopes (IDP_SCOPES) must include openid");
        }

        return list;
    }

    private static bool IsLoopback(Uri url) =>
        LoopbackHosts.Contains(url.Host) || url.Host.EndsWith(".localhost", StringComparison.OrdinalIgnoreCase);

    /// <summary>Kept exactly as written: the auth server compares resources as strings.</summary>
    private static string? AbsoluteUri(string? value, string label, List<string> problems)
    {
        if (value is null)
        {
            return null;
        }

        if (!Uri.TryCreate(value, UriKind.Absolute, out _) || value.Any(char.IsWhiteSpace))
        {
            problems.Add($"{label} must be an absolute URI");
            return null;
        }

        return value;
    }

    private static ResourceMetadataSettings? MetadataFor(ResourceMetadataOptions? options, string audience, List<string> problems)
    {
        if (options is not { Enabled: true })
        {
            return null;
        }

        if (!Uri.TryCreate(audience, UriKind.Absolute, out var url)
            || (url.Scheme != Uri.UriSchemeHttps && url.Scheme != Uri.UriSchemeHttp)
            || url.Query.Length > 0 || url.Fragment.Length > 0)
        {
            problems.Add("ResourceMetadata needs Audience (IDP_AUDIENCE) to be an http(s) URL with no query, like https://mcp.example.com/mcp");
            return null;
        }

        var scopes = options.Scopes.Select(scope => scope.Trim())
            .Where(scope => scope.Length > 0 && scope != "offline_access")
            .Distinct(StringComparer.Ordinal)
            .ToList();
        if (scopes.Any(scope => scope.Any(char.IsWhiteSpace)))
        {
            problems.Add("ResourceMetadata's scopes can't hold spaces");
        }

        var path = ResourceMetadataPath + WithoutTrailingSlashes(url.AbsolutePath);
        var name = string.IsNullOrWhiteSpace(options.Name) ? null : options.Name.Trim();
        return new ResourceMetadataSettings(url.GetLeftPart(UriPartial.Authority) + path, path, scopes, name);
    }
}

/// <summary>Fills in each setting left unset from its IDP_* variable.</summary>
internal sealed class NextIdpEnvironmentFallback(IConfiguration? configuration) : IPostConfigureOptions<NextIdpOptions>
{
    private readonly List<string> _problems = [];

    public IReadOnlyList<string> Problems => _problems;

    public void PostConfigure(string? name, NextIdpOptions options)
    {
        _problems.Clear();
        options.Issuer = Pick(options.Issuer, "IDP_ISSUER");
        options.ClientId = Pick(options.ClientId, "IDP_CLIENT_ID");
        options.ClientSecret = Pick(options.ClientSecret, "IDP_CLIENT_SECRET");
        options.Resource = Pick(options.Resource, "IDP_RESOURCE");
        options.Audience = Pick(options.Audience, "IDP_AUDIENCE");
        options.AppUrl = Pick(options.AppUrl, "IDP_APP_URL");
        if ((options.Scopes is null || options.Scopes.Count == 0) && Pick(null, "IDP_SCOPES") is { } scopes)
        {
            options.Scopes = scopes.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        }

        options.AcceptOwnTokens ??= Flag("IDP_ACCEPT_OWN_TOKENS", "AcceptOwnTokens");
        options.AllowHttp ??= Flag("IDP_ALLOW_HTTP", "AllowHttp");
        if (options.ResourceMetadata is null && Flag("IDP_RESOURCE_METADATA", "ResourceMetadata") == true)
        {
            options.ResourceMetadata = new ResourceMetadataOptions();
        }
    }

    private string? Read(string variable) =>
        configuration is null ? Environment.GetEnvironmentVariable(variable) : configuration[variable];

    /// <summary>The option if it was set, else the variable; blanks count as unset.</summary>
    private string? Pick(string? option, string variable)
    {
        var value = (option ?? Read(variable))?.Trim();
        return string.IsNullOrEmpty(value) ? null : value;
    }

    private bool? Flag(string variable, string label)
    {
        var value = Read(variable)?.Trim();
        if (string.IsNullOrEmpty(value))
        {
            return null;
        }

        if (bool.TryParse(value, out var flag))
        {
            return flag;
        }

        _problems.Add($"{label} ({variable}) must be \"true\" or \"false\"");
        return null;
    }
}

/// <summary>Checks the settings at startup, naming every problem in one error.</summary>
internal sealed class NextIdpOptionsValidator(NextIdpParts parts, NextIdpEnvironmentFallback fallback)
    : IValidateOptions<NextIdpOptions>
{
    public ValidateOptionsResult Validate(string? name, NextIdpOptions options)
    {
        var problems = new List<string>(fallback.Problems);
        NextIdpSettings.Resolve(options, parts, problems);
        return problems.Count == 0
            ? ValidateOptionsResult.Success
            : ValidateOptionsResult.Fail(problems.Select(problem => $"nextidp is misconfigured: {problem}."));
    }
}
