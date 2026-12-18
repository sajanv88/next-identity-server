using System.Text.Json;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace NextIdp.AspNetCore.SignIn;

/// <summary>
/// Checks a logout token (OIDC Back-Channel Logout 1.0, 2.6) as the npm and Python packages do: signed
/// by one of the issuer's keys, <c>iss</c> the issuer, <c>aud</c> this client, <c>exp</c> not passed
/// (60 seconds of skew), an <c>iat</c>, the back-channel logout event, a <c>sid</c> or a <c>sub</c>, and
/// no <c>nonce</c>, so an ID token can't pass for one. Its <c>typ</c>, when there is one, must be
/// logout+jwt.
/// </summary>
internal sealed class LogoutTokens(IdTokenHandler idTokens)
{
    private const string BackchannelLogoutEvent = "http://schemas.openid.net/event/backchannel-logout";

    /// <summary>The session (<c>sid</c>) or person (<c>sub</c>) the auth server ended; throws invalid_logout_token.</summary>
    public async Task<(string? Sid, string? Sub)> VerifyAsync(string token)
    {
        // The ID token handler checks the signature, issuer, audience and expiry against the same keys.
        var result = await idTokens.ValidateTokenAsync(token, new TokenValidationParameters()).ConfigureAwait(false);
        if (!result.IsValid || result.SecurityToken is not JsonWebToken jwt)
        {
            throw Invalid("The logout token didn't verify.");
        }

        if (jwt.TryGetHeaderValue<string>("typ", out var typ) && typ is not null
            && !typ.Equals("logout+jwt", StringComparison.OrdinalIgnoreCase)
            && !typ.Equals("application/logout+jwt", StringComparison.OrdinalIgnoreCase))
        {
            throw Invalid("The token isn't a logout token (typ).");
        }

        if (!jwt.TryGetPayloadValue<long>("iat", out _))
        {
            throw Invalid("The logout token has no iat.");
        }

        if (!jwt.TryGetPayloadValue<JsonElement>("events", out var events)
            || events.ValueKind != JsonValueKind.Object
            || !events.TryGetProperty(BackchannelLogoutEvent, out var logoutEvent)
            || logoutEvent.ValueKind != JsonValueKind.Object)
        {
            throw Invalid("The logout token has no back-channel logout event.");
        }

        if (jwt.TryGetClaim("nonce", out _))
        {
            throw Invalid("A logout token can't have a nonce.");
        }

        var sid = jwt.TryGetPayloadValue<string>("sid", out var session) && session is { Length: > 0 } ? session : null;
        var sub = jwt.TryGetPayloadValue<string>("sub", out var subject) && subject is { Length: > 0 } ? subject : null;
        return sid is null && sub is null
            ? throw Invalid("The logout token names no session (sid) and no one (sub).")
            : (sid, sub);
    }

    private static NextIdpException Invalid(string message) => new(NextIdpErrorCodes.InvalidLogoutToken, message, 400);
}
