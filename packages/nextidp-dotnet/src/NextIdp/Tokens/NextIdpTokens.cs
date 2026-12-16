using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;
using NextIdp.Http;
using NextIdp.Tokens;

namespace NextIdp;

/// <summary>A service's own tokens (client credentials) and exchanged ones (RFC 8693).</summary>
public interface INextIdpTokens
{
    /// <summary>
    /// A token for this service itself: asked for once, kept until shortly before it expires, one
    /// request at a time per scopes and API, a refusal never kept. <paramref name="resource"/> defaults
    /// to <see cref="NextIdpOptions.Resource"/>. Throws service_token_failed when it's refused.
    /// </summary>
    Task<string> GetServiceTokenAsync(
        IEnumerable<string>? scopes = null,
        string? resource = null,
        bool fresh = false,
        CancellationToken cancellationToken = default);

    /// <summary>Forgets a kept service token an API refused (401), so the next call asks for a new one.</summary>
    void DropServiceToken(string token);

    /// <summary>
    /// Trades the token this API was called with (the person's) for one meant for
    /// <paramref name="resource"/>, the API it calls next, for the same person. Kept per token, API
    /// and scopes until shortly before it expires, and never past the token it came from. Throws
    /// token_exchange_failed when it's refused.
    /// </summary>
    Task<string> ExchangeAsync(
        string subjectToken,
        string resource,
        IEnumerable<string>? scopes = null,
        bool fresh = false,
        CancellationToken cancellationToken = default);

    /// <summary>Forgets a kept exchanged token an API refused.</summary>
    void DropExchangedToken(string token);
}

internal sealed class NextIdpTokens(
    IOptions<NextIdpOptions> options,
    NextIdpParts parts,
    Discovery discovery,
    IdpHttp http,
    TimeProvider time) : INextIdpTokens
{
    private const string TokenExchangeGrant = "urn:ietf:params:oauth:grant-type:token-exchange";
    private const string AccessTokenType = "urn:ietf:params:oauth:token-type:access_token";

    private readonly Lazy<NextIdpSettings> _settings = new(() => NextIdpSettings.ResolveOrThrow(options.Value, parts));
    private readonly TokenCache _service = new(100, time);
    private readonly TokenCache _exchanged = new(500, time);

    /// <summary>The scopes as the token endpoint gets them, sorted, so the same set is one key.</summary>
    internal static string? ScopeOf(IEnumerable<string>? scopes)
    {
        var list = (scopes ?? []).Select(scope => scope.Trim()).Where(scope => scope.Length > 0).Distinct(StringComparer.Ordinal).ToList();
        if (list.Any(scope => scope.Any(char.IsWhiteSpace)))
        {
            throw NextIdpException.Misconfiguration("a scope can't hold spaces");
        }

        list.Sort(StringComparer.Ordinal);
        return list.Count > 0 ? string.Join(' ', list) : null;
    }

    /// <summary>As written: the auth server compares resources as strings.</summary>
    internal static string? ResourceOf(string? resource) =>
        resource is null || (Uri.TryCreate(resource, UriKind.Absolute, out _) && !resource.Any(char.IsWhiteSpace))
            ? resource
            : throw NextIdpException.Misconfiguration("resource must be an absolute URI");

    internal static string KeyOf(params string?[] parts) => JsonSerializer.Serialize(parts, NextIdpJson.Default.StringArray);

    internal string ServiceKey(IEnumerable<string>? scopes, string? resource) =>
        KeyOf(ResourceOf(resource ?? _settings.Value.Resource), ScopeOf(scopes));

    public Task<string> GetServiceTokenAsync(
        IEnumerable<string>? scopes = null,
        string? resource = null,
        bool fresh = false,
        CancellationToken cancellationToken = default)
    {
        var settings = _settings.Value;
        var client = settings.RequireClient();
        var scope = ScopeOf(scopes);
        var target = ResourceOf(resource ?? settings.Resource);
        return _service.GetAsync(
            KeyOf(target, scope),
            async () =>
            {
                var form = new List<KeyValuePair<string, string>> { new("grant_type", "client_credentials") };
                if (scope is not null)
                {
                    form.Add(new("scope", scope));
                }

                if (target is not null)
                {
                    form.Add(new("resource", target));
                }

                var (token, expiresIn) = await RequestAsync(settings, client, form, NextIdpErrorCodes.ServiceTokenFailed, "service").ConfigureAwait(false);
                return Issued.From(token, expiresIn, time.GetUtcNow());
            },
            fresh).WaitAsync(cancellationToken);
    }

    public void DropServiceToken(string token) => _service.Drop(token);

    internal void DropServiceKey(string key) => _service.DropKey(key);

    public Task<string> ExchangeAsync(
        string subjectToken,
        string resource,
        IEnumerable<string>? scopes = null,
        bool fresh = false,
        CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrEmpty(subjectToken);
        var settings = _settings.Value;
        var client = settings.RequireClient();
        var target = ResourceOf(resource) ?? throw NextIdpException.Misconfiguration("ExchangeAsync needs a resource");
        var scope = ScopeOf(scopes);
        return _exchanged.GetAsync(
            ExchangeKey(subjectToken, target, scope),
            async () =>
            {
                var form = new List<KeyValuePair<string, string>>
                {
                    new("grant_type", TokenExchangeGrant),
                    new("subject_token", subjectToken),
                    new("subject_token_type", AccessTokenType),
                    new("requested_token_type", AccessTokenType),
                    new("resource", target),
                };
                if (scope is not null)
                {
                    form.Add(new("scope", scope));
                }

                var (token, expiresIn) = await RequestAsync(settings, client, form, NextIdpErrorCodes.TokenExchangeFailed, "exchange").ConfigureAwait(false);
                return Issued.From(token, expiresIn, time.GetUtcNow(), ExpiryOf(subjectToken));
            },
            fresh).WaitAsync(cancellationToken);
    }

    public void DropExchangedToken(string token) => _exchanged.Drop(token);

    internal void DropExchangedKey(string key) => _exchanged.DropKey(key);

    /// <summary>By the token's hash: the kept map never holds the person's token itself.</summary>
    internal static string ExchangeKey(string subjectToken, string resource, string? scope) =>
        KeyOf(Convert.ToBase64String(SHA256.HashData(Encoding.UTF8.GetBytes(subjectToken))), resource, scope);

    /// <summary>When a JWT says it expires, without checking it (it was checked when the API was called).</summary>
    internal static DateTimeOffset? ExpiryOf(string token)
    {
        var parts = token.Split('.');
        if (parts.Length != 3)
        {
            return null;
        }

        try
        {
            using var payload = JsonDocument.Parse(Base64UrlEncoder.DecodeBytes(parts[1]));
            return payload.RootElement.ValueKind == JsonValueKind.Object
                && payload.RootElement.TryGetProperty("exp", out var exp)
                && exp.ValueKind == JsonValueKind.Number
                && exp.TryGetInt64(out var seconds)
                ? DateTimeOffset.FromUnixTimeSeconds(seconds)
                : null;
        }
        catch (Exception error) when (error is FormatException or JsonException or ArgumentException)
        {
            return null;
        }
    }

    private async Task<(string Token, long? ExpiresIn)> RequestAsync(
        NextIdpSettings settings,
        (string ClientId, string ClientSecret) client,
        List<KeyValuePair<string, string>> form,
        string code,
        string kind)
    {
        try
        {
            var document = await discovery.GetAsync(settings.Issuer).ConfigureAwait(false);
            IdpAnswer answer;
            try
            {
                // Never cancelled by one caller: others may be waiting for the same token.
                answer = await http.PostFormAsync(document.TokenEndpoint, form, CancellationToken.None, client).ConfigureAwait(false);
            }
            catch (HttpRequestException error)
            {
                throw new NextIdpException(code, "The token endpoint didn't answer.", innerException: error);
            }

            if (!answer.Ok)
            {
                throw new NextIdpException(code, $"The token endpoint refused: {answer.OAuthError() ?? answer.Status.ToString(System.Globalization.CultureInfo.InvariantCulture)}.", answer.Status);
            }

            if (answer.String("access_token") is not { Length: > 0 } token)
            {
                throw new NextIdpException(code, "The token endpoint's answer isn't valid.");
            }

            long? expiresIn = answer.Data is { } data && data.TryGetProperty("expires_in", out var lifetime)
                && lifetime.ValueKind == JsonValueKind.Number && lifetime.TryGetInt64(out var seconds)
                ? seconds
                : null;
            Telemetry.TokenRequested(kind, "ok");
            return (token, expiresIn);
        }
        catch (NextIdpException error)
        {
            Telemetry.TokenRequested(kind, error.Code);
            throw;
        }
    }
}
