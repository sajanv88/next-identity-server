using System.Globalization;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;

namespace NextIdp.AspNetCore.SignIn;

/// <summary>
/// Refreshes a session's tokens a minute before the access token expires, from the cookie handler's
/// <c>OnValidatePrincipal</c>. One request per refresh token, shared by the requests that arrive
/// together and kept 30 seconds, because the server rotates refresh tokens. Only a 400 or 401 ends the
/// session; anything else keeps it as it is until the next request tries again. With a store, it also
/// ends a session the auth server ended (back-channel logout).
/// </summary>
internal sealed partial class SessionRefresher(
    SignInRequests requests,
    IdTokenHandler idTokens,
    TimeProvider time,
    ILogger<SessionRefresher> logger,
    DistributedTicketStore? store = null)
{
    private static readonly TimeSpan Ahead = TimeSpan.FromMinutes(1);
    private static readonly TimeSpan SharedFor = TimeSpan.FromSeconds(30);

    private readonly Dictionary<string, Shared> _shared = new(StringComparer.Ordinal);
    private readonly Lock _gate = new();

    internal enum Kind
    {
        Refreshed,
        Refused,
        Failed,
    }

    public async Task ValidateAsync(CookieValidatePrincipalContext context)
    {
        var properties = context.Properties;
        if (store is not null && context.Principal is { } principal
            && await store.EndedAsync(principal, properties, context.HttpContext.RequestAborted).ConfigureAwait(false))
        {
            LogEnded(logger);
            await RejectAsync(context).ConfigureAwait(false);
            return;
        }

        var refreshToken = properties.GetTokenValue("refresh_token");
        if (refreshToken is null || !ExpiresAt(properties, out var expiresAt) || expiresAt - time.GetUtcNow() > Ahead)
        {
            return;
        }

        var outcome = await SharedAsync(refreshToken, context.Principal?.FindFirstValue("sub")).ConfigureAwait(false);
        switch (outcome.Kind)
        {
            case Kind.Refreshed:
                Apply(properties, outcome.Tokens!, outcome.IdToken);
                context.ShouldRenew = true;
                break;
            case Kind.Refused:
                if (await RefreshedElsewhereAsync(context.HttpContext, refreshToken).ConfigureAwait(false) is { } latest)
                {
                    context.ReplacePrincipal(latest.Principal);
                    properties.Items.Clear();
                    foreach (var (name, value) in latest.Properties.Items)
                    {
                        properties.Items[name] = value;
                    }

                    break;
                }

                await RejectAsync(context).ConfigureAwait(false);
                break;
        }
    }

    private static async Task RejectAsync(CookieValidatePrincipalContext context)
    {
        context.RejectPrincipal();
        await context.HttpContext.SignOutAsync(NextIdpDefaults.CookieScheme).ConfigureAwait(false);
    }

    /// <summary>
    /// The server rotates refresh tokens, so another instance that refreshed this session first makes
    /// ours look refused. The store then holds the session with the newer token: keep that one.
    /// </summary>
    private async Task<AuthenticationTicket?> RefreshedElsewhereAsync(HttpContext context, string refreshToken)
    {
        if (store is null || await store.ReloadAsync(context).ConfigureAwait(false) is not { } latest)
        {
            return null;
        }

        return latest.Properties.GetTokenValue("refresh_token") is { } newer && newer != refreshToken ? latest : null;
    }

    internal static bool ExpiresAt(AuthenticationProperties properties, out DateTimeOffset expiresAt)
    {
        expiresAt = default;
        return properties.GetTokenValue("expires_at") is { } value
            && DateTimeOffset.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out expiresAt);
    }

    /// <summary>The tokens as the OpenID Connect handler saves them, with <c>expires_at</c> from <c>expires_in</c>.</summary>
    internal void Apply(AuthenticationProperties properties, SessionTokens tokens, string? idToken)
    {
        var kept = properties.GetTokens().ToDictionary(token => token.Name, token => token.Value, StringComparer.Ordinal);
        kept["access_token"] = tokens.AccessToken;
        if (tokens.RefreshToken is { } refreshToken)
        {
            kept["refresh_token"] = refreshToken;
        }

        if (idToken is not null)
        {
            kept["id_token"] = idToken;
        }

        if (tokens.ExpiresIn is { } seconds)
        {
            kept["expires_at"] = (time.GetUtcNow() + TimeSpan.FromSeconds(seconds)).ToString("o", CultureInfo.InvariantCulture);
        }
        else
        {
            kept.Remove("expires_at");
        }

        properties.StoreTokens(kept.Select(token => new AuthenticationToken { Name = token.Key, Value = token.Value }));
        if (tokens.Scope is { } scope)
        {
            properties.Items[SignInEvents.ScopeItem] = scope;
        }
    }

    private Task<Outcome> SharedAsync(string refreshToken, string? subject)
    {
        var id = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(refreshToken)));
        lock (_gate)
        {
            var now = time.GetUtcNow();
            foreach (var key in _shared.Where(entry => entry.Value.Until <= now).Select(entry => entry.Key).ToList())
            {
                _shared.Remove(key);
            }

            if (_shared.TryGetValue(id, out var existing))
            {
                return existing.Task;
            }

            var shared = new Shared();
            _shared[id] = shared;
            shared.Task = KeepAsync(shared, refreshToken, subject);
            return shared.Task;
        }
    }

    private async Task<Outcome> KeepAsync(Shared shared, string refreshToken, string? subject)
    {
        await Task.Yield();
        var outcome = await RefreshAsync(refreshToken, subject).ConfigureAwait(false);
        lock (_gate)
        {
            shared.Until = time.GetUtcNow() + SharedFor;
        }

        return outcome;
    }

    private async Task<Outcome> RefreshAsync(string refreshToken, string? subject)
    {
        try
        {
            var answer = await requests.RefreshAsync(refreshToken, CancellationToken.None).ConfigureAwait(false);
            if (answer.Status is 400 or 401)
            {
                return Finish(Kind.Refused, answer.OAuthError() ?? "refused");
            }

            if (SessionTokens.From(answer) is not { } tokens)
            {
                return Finish(Kind.Failed, $"status_{answer.Status}");
            }

            var idToken = tokens.IdToken is { } issued && subject is not null
                ? await idTokens.CheckRefreshedAsync(issued, subject).ConfigureAwait(false)
                : null;
            if (tokens.IdToken is not null && idToken is null)
            {
                LogIdTokenRefused(logger);
            }

            Telemetry.SessionRefreshed("ok");
            return new Outcome(Kind.Refreshed, tokens, idToken);
        }
        catch (Exception error) when (error is HttpRequestException or NextIdpException)
        {
            return Finish(Kind.Failed, error is NextIdpException failure ? failure.Code : "no_answer");
        }
    }

    private Outcome Finish(Kind kind, string reason)
    {
        Telemetry.SessionRefreshed(kind == Kind.Refused ? "refused" : "failed");
        LogRefreshFailed(logger, NextIdpErrorCodes.RefreshFailed, reason);
        return new Outcome(kind, null, null);
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "nextidp: {Code} ({Reason})")]
    private static partial void LogRefreshFailed(ILogger logger, string code, string reason);

    [LoggerMessage(Level = LogLevel.Information, Message = "nextidp: the auth server ended this session (back-channel logout)")]
    private static partial void LogEnded(ILogger logger);

    [LoggerMessage(Level = LogLevel.Warning, Message = "nextidp: a refresh brought an ID token that didn't check out; the previous one is kept")]
    private static partial void LogIdTokenRefused(ILogger logger);

    internal sealed record Outcome(Kind Kind, SessionTokens? Tokens, string? IdToken);

    private sealed class Shared
    {
        public Task<Outcome> Task { get; set; } = null!;

        /// <summary>Set once it's done: kept until then for the requests that arrive meanwhile.</summary>
        public DateTimeOffset? Until { get; set; }
    }
}
