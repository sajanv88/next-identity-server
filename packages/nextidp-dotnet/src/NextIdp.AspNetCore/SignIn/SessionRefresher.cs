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

    /// <summary>What a refresh answers once its session signed out: a refusal, so it ends wherever it's sent.</summary>
    private static readonly Outcome SignedOut = new(Kind.Refused, null, null);

    private static string IdOf(string refreshToken) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(refreshToken)));

    /// <summary>Drops what's past its 30 seconds; a refresh under way has no end yet and stays. The caller holds the gate.</summary>
    private void Prune(DateTimeOffset now)
    {
        foreach (var key in _shared.Where(entry => entry.Value.Until <= now).Select(entry => entry.Key).ToList())
        {
            _shared.Remove(key);
        }
    }

    /// <summary>
    /// Ends what refresh sharing keeps for a session that signs out with <paramref name="refreshToken"/>.
    /// Every refresh linked to it, before or after, is refused until it would have been dropped anyway, the
    /// signing-out token included, so an old cookie can't refresh its way back in, even before the
    /// revocations reach the auth server; a refresh still under way is marked, and refuses when it lands.
    /// Returns the newer refresh tokens the chain brought, to revoke as well.
    /// </summary>
    internal IReadOnlyList<string> EndShared(string refreshToken)
    {
        lock (_gate)
        {
            var now = time.GetUtcNow();
            Prune(now);
            var chain = new HashSet<string>(StringComparer.Ordinal) { IdOf(refreshToken) };
            var newer = new List<string>();
            for (var grown = true; grown;)
            {
                grown = false;
                foreach (var (key, entry) in _shared)
                {
                    var next = entry.Result?.Tokens?.RefreshToken;
                    var nextId = next is null ? null : IdOf(next);
                    if (!chain.Contains(key) && (nextId is null || !chain.Contains(nextId)))
                    {
                        continue;
                    }

                    grown |= chain.Add(key);
                    if (nextId is not null && chain.Add(nextId))
                    {
                        grown = true;
                        newer.Add(next!);
                    }
                }
            }

            foreach (var id in chain)
            {
                if (_shared.TryGetValue(id, out var held) && held.Result is null)
                {
                    held.SignedOut = true;
                    continue;
                }

                _shared[id] = new Shared { Task = Task.FromResult(SignedOut), Result = SignedOut, SignedOut = true, Until = now + SharedFor };
            }

            return newer;
        }
    }

    private Task<Outcome> SharedAsync(string refreshToken, string? subject)
    {
        var id = IdOf(refreshToken);
        lock (_gate)
        {
            Prune(time.GetUtcNow());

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
        string? revoke = null;
        lock (_gate)
        {
            // Under the gate, so a sign-out finds it either under way (and marks it) or done (and sees
            // the token it brought).
            if (shared.SignedOut)
            {
                revoke = outcome.Tokens?.RefreshToken;
                outcome = SignedOut;
            }

            shared.Result = outcome;
            shared.Until = time.GetUtcNow() + SharedFor;
        }

        if (revoke is not null)
        {
            await requests.RevokeAsync(revoke).ConfigureAwait(false);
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

        /// <summary>What it brought, once it's done.</summary>
        public Outcome? Result { get; set; }

        /// <summary>Set by a sign-out: it refuses, and what it brought is revoked.</summary>
        public bool SignedOut { get; set; }
    }
}
