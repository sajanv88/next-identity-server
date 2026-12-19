using System.Text.Json;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using NextIdp.Http;

namespace NextIdp.AspNetCore.SignIn;

/// <summary>
/// What signing in asks the auth server: the code, a refresh, revocation, userinfo and a push (PAR).
/// A confidential client authenticates with HTTP Basic, a public one sends its <c>client_id</c>, as in
/// the npm and Python packages.
/// </summary>
internal sealed partial class SignInRequests(
    IOptions<NextIdpOptions> options,
    NextIdpParts parts,
    Discovery discovery,
    IdpHttp http,
    ILogger<SignInRequests> logger)
{
    private readonly Lazy<NextIdpSettings> _settings = new(() => NextIdpSettings.ResolveOrThrow(options.Value, parts));

    public NextIdpSettings Settings => _settings.Value;

    public Task<DiscoveryDocument> DiscoveryAsync() => discovery.GetAsync(Settings.Issuer);

    public async Task<IdpAnswer> RedeemCodeAsync(string code, string? verifier, string redirectUri, CancellationToken cancellationToken)
    {
        var document = await DiscoveryAsync().ConfigureAwait(false);
        var form = new List<KeyValuePair<string, string>>
        {
            new("grant_type", "authorization_code"),
            new("code", code),
            new("redirect_uri", redirectUri),
        };
        if (verifier is not null)
        {
            form.Add(new("code_verifier", verifier));
        }

        return await PostAsync(document.TokenEndpoint, form, cancellationToken).ConfigureAwait(false);
    }

    public async Task<IdpAnswer> RefreshAsync(string refreshToken, CancellationToken cancellationToken)
    {
        var document = await DiscoveryAsync().ConfigureAwait(false);
        return await PostAsync(
            document.TokenEndpoint,
            [new("grant_type", "refresh_token"), new("refresh_token", refreshToken)],
            cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Revokes a refresh token at sign-out, when the server offers revocation (RFC 7009). Never throws.</summary>
    public async Task RevokeAsync(string refreshToken)
    {
        try
        {
            var document = await DiscoveryAsync().ConfigureAwait(false);
            if (document.RevocationEndpoint is { } endpoint)
            {
                await PostAsync(
                    endpoint,
                    [new("token", refreshToken), new("token_type_hint", "refresh_token")],
                    CancellationToken.None,
                    withResource: false).ConfigureAwait(false);
            }
        }
        catch (Exception error) when (error is HttpRequestException or NextIdpException)
        {
            LogRevocationFailed(logger, error is NextIdpException failure ? failure.Code : "no_answer");
        }
    }

    public async Task<IdpAnswer?> UserinfoAsync(string accessToken, CancellationToken cancellationToken)
    {
        var document = await DiscoveryAsync().ConfigureAwait(false);
        return document.UserinfoEndpoint is { } endpoint
            ? await http.GetAsync(endpoint, cancellationToken, accessToken).ConfigureAwait(false)
            : null;
    }

    /// <summary>Pushes a sign-in's parameters (RFC 9126) and returns the <c>request_uri</c>; tried once.</summary>
    public async Task<string> PushAsync(string endpoint, IEnumerable<KeyValuePair<string, string>> parameters, CancellationToken cancellationToken)
    {
        IdpAnswer answer;
        try
        {
            answer = await PostAsync(
                endpoint,
                parameters.Where(parameter => parameter.Key != "client_secret"),
                cancellationToken,
                withResource: false,
                withClientId: false).ConfigureAwait(false);
        }
        catch (HttpRequestException error)
        {
            throw new NextIdpException(NextIdpErrorCodes.PushedAuthorizationFailed, "The push got no answer.", innerException: error);
        }

        return answer.Ok && answer.String("request_uri") is { Length: > 0 } requestUri
            ? requestUri
            : throw new NextIdpException(
                NextIdpErrorCodes.PushedAuthorizationFailed,
                $"The push was refused ({answer.Status}{(answer.OAuthError() is { } refusal ? $", {refusal}" : string.Empty)}).",
                answer.Status);
    }

    private Task<IdpAnswer> PostAsync(
        string endpoint,
        IEnumerable<KeyValuePair<string, string>> form,
        CancellationToken cancellationToken,
        bool withResource = true,
        bool withClientId = true)
    {
        var settings = Settings;
        var fields = form.ToList();
        if (withResource && settings.Resource is { } resource)
        {
            fields.Add(new("resource", resource));
        }

        if (settings.ClientSecret is { } secret)
        {
            return http.PostFormAsync(endpoint, fields, cancellationToken, (settings.ClientId!, secret));
        }

        if (withClientId)
        {
            fields.Add(new("client_id", settings.ClientId!));
        }

        return http.PostFormAsync(endpoint, fields, cancellationToken);
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "nextidp: the refresh token couldn't be revoked at sign-out ({Reason})")]
    private static partial void LogRevocationFailed(ILogger logger, string reason);
}

/// <summary>A token endpoint's answer for a session.</summary>
internal sealed record SessionTokens(string AccessToken, string? RefreshToken, string? IdToken, long? ExpiresIn, string? Scope)
{
    public static SessionTokens? From(IdpAnswer answer)
    {
        if (!answer.Ok || answer.String("access_token") is not { Length: > 0 } accessToken)
        {
            return null;
        }

        long? expiresIn = answer.Data is { ValueKind: JsonValueKind.Object } data && data.TryGetProperty("expires_in", out var value)
            && value.ValueKind == JsonValueKind.Number && value.TryGetInt64(out var seconds) && seconds > 0
            ? seconds
            : null;
        return new SessionTokens(accessToken, answer.String("refresh_token"), answer.String("id_token"), expiresIn, answer.String("scope"));
    }
}
