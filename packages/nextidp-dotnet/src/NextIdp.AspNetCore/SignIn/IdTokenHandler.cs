using System.Text.Json;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using NextIdp.Keys;

namespace NextIdp.AspNetCore.SignIn;

/// <summary>
/// Checks ID tokens for the OpenID Connect handler and after a refresh: the key comes from nextidp's
/// key cache (Ed25519 included, which IdentityModel can't read from a JWKS), and the lifetime is
/// checked against the app's <see cref="TimeProvider"/> with 60 seconds of skew, as for access tokens.
/// </summary>
internal sealed class IdTokenHandler(SignInRequests requests, SigningKeys keys, TimeProvider time) : JsonWebTokenHandler
{
    private static readonly TimeSpan ClockSkew = TimeSpan.FromSeconds(60);

    public override async Task<TokenValidationResult> ValidateTokenAsync(string token, TokenValidationParameters validationParameters)
    {
        ArgumentNullException.ThrowIfNull(validationParameters);
        JsonWebToken jwt;
        SecurityKey? key;
        try
        {
            jwt = ReadJsonWebToken(token);
            if (!SigningKeys.Algorithms.Contains(jwt.Alg))
            {
                return Invalid("The ID token isn't signed with an algorithm the issuer uses.");
            }

            var document = await requests.DiscoveryAsync().ConfigureAwait(false);
            key = await keys.FindAsync(document.JwksUri, jwt.TryGetHeaderValue<string>("kid", out var kid) ? kid : null, jwt.Alg, CancellationToken.None)
                .ConfigureAwait(false);
        }
        catch (Exception error) when (error is ArgumentException or SecurityTokenException or NextIdpException)
        {
            return Invalid("The ID token couldn't be read, or the issuer's keys couldn't be fetched.");
        }

        if (key is null)
        {
            return Invalid("No key of the issuer's signed this ID token.");
        }

        var settings = requests.Settings;
        var parameters = validationParameters.Clone();
        parameters.ConfigurationManager = null;
        parameters.IssuerSigningKeyResolver = null;
        parameters.IssuerSigningKeys = null;
        parameters.IssuerSigningKey = key;
        parameters.ValidAlgorithms = [jwt.Alg];
        parameters.CryptoProviderFactory = key is Ed25519SecurityKey ? Ed25519CryptoProvider.Factory : null;
        parameters.ValidIssuer = settings.Issuer;
        parameters.ValidIssuers = null;
        parameters.ValidAudience = settings.ClientId;
        parameters.ValidAudiences = null;
        parameters.RequireSignedTokens = true;
        parameters.ValidateIssuerSigningKey = false;
        parameters.ValidateLifetime = false;
        var result = await base.ValidateTokenAsync(token, parameters).ConfigureAwait(false);
        if (!result.IsValid)
        {
            return result;
        }

        return Current(jwt) ? result : Invalid("The ID token has expired.");
    }

    /// <summary>A new ID token from a refresh, for the same person; null if it doesn't check out.</summary>
    public async Task<string?> CheckRefreshedAsync(string idToken, string subject)
    {
        var result = await ValidateTokenAsync(idToken, new TokenValidationParameters()).ConfigureAwait(false);
        return result.IsValid && result.SecurityToken is JsonWebToken jwt && jwt.Subject == subject ? idToken : null;
    }

    private bool Current(JsonWebToken jwt)
    {
        var now = time.GetUtcNow();
        if (!jwt.TryGetPayloadValue<long>("exp", out var expires) || DateTimeOffset.FromUnixTimeSeconds(expires) + ClockSkew <= now)
        {
            return false;
        }

        return !jwt.TryGetPayloadValue<JsonElement>("nbf", out _)
            || (jwt.TryGetPayloadValue<long>("nbf", out var notBefore) && DateTimeOffset.FromUnixTimeSeconds(notBefore) - ClockSkew <= now);
    }

    private static TokenValidationResult Invalid(string message) =>
        new() { IsValid = false, Exception = new SecurityTokenValidationException(message) };
}
