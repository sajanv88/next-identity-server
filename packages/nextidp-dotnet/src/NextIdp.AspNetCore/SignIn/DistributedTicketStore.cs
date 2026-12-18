using System.Globalization;
using System.Security.Claims;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.Caching.Distributed;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace NextIdp.AspNetCore.SignIn;

/// <summary>
/// Keeps sessions in an <see cref="IDistributedCache"/>, so the cookie holds only a key: the auth
/// server can then end a session from its side (back-channel logout). Each ticket is protected with
/// Data Protection before it's stored, so a copy of the cache holds no readable tokens. Keys are the
/// npm package's, per client, so apps sharing one cache never see or end each other's sessions.
/// </summary>
internal sealed class DistributedTicketStore : ITicketStore
{
    /// <summary>When the session began, in Unix seconds: a person's sign-out everywhere ends what began before it.</summary>
    internal const string CreatedItem = ".nextidp.created";

    private static readonly object KeyItem = new();

    private readonly IDistributedCache _cache;
    private readonly IDataProtector _protector;
    private readonly TimeProvider _time;
    private readonly TimeSpan _maxAge;
    private readonly string _prefix;

    public DistributedTicketStore(
        IDistributedCache cache,
        IDataProtectionProvider protection,
        SignInRequests requests,
        IOptions<NextIdpSignInOptions> options,
        TimeProvider time)
    {
        _cache = cache;
        _protector = protection.CreateProtector("NextIdp.SessionStore.v1");
        _time = time;
        _maxAge = options.Value.SessionMaxAge;
        _prefix = $"nextidp:{Uri.EscapeDataString(requests.Settings.ClientId!)}";
    }

    private string SessionKey(string id) => $"{_prefix}:session:{id}";

    private string SidKey(string sid) => $"{_prefix}:ended-sid:{Uri.EscapeDataString(sid)}";

    private string SubKey(string sub) => $"{_prefix}:ended-sub:{Uri.EscapeDataString(sub)}";

    public Task<string> StoreAsync(AuthenticationTicket ticket) => StoreAsync(ticket, CancellationToken.None);

    public Task<string> StoreAsync(AuthenticationTicket ticket, HttpContext httpContext, CancellationToken cancellationToken) =>
        StoreAsync(ticket, cancellationToken);

    public async Task<string> StoreAsync(AuthenticationTicket ticket, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(ticket);
        ticket.Properties.Items.TryAdd(CreatedItem, NowSeconds().ToString(CultureInfo.InvariantCulture));
        var id = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
        await SaveAsync(id, ticket, cancellationToken).ConfigureAwait(false);
        return id;
    }

    public Task RenewAsync(string key, AuthenticationTicket ticket) => RenewAsync(key, ticket, CancellationToken.None);

    public Task RenewAsync(string key, AuthenticationTicket ticket, CancellationToken cancellationToken) =>
        SaveAsync(key, ticket, cancellationToken);

    public Task RenewAsync(string key, AuthenticationTicket ticket, HttpContext httpContext, CancellationToken cancellationToken) =>
        SaveAsync(key, ticket, cancellationToken);

    public Task<AuthenticationTicket?> RetrieveAsync(string key) => RetrieveAsync(key, CancellationToken.None);

    public Task<AuthenticationTicket?> RetrieveAsync(string key, CancellationToken cancellationToken) => ReadAsync(key, cancellationToken);

    public Task<AuthenticationTicket?> RetrieveAsync(string key, HttpContext httpContext, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(httpContext);
        httpContext.Items[KeyItem] = key;
        return ReadAsync(key, cancellationToken);
    }

    public Task RemoveAsync(string key) => RemoveAsync(key, CancellationToken.None);

    public Task RemoveAsync(string key, CancellationToken cancellationToken) => _cache.RemoveAsync(SessionKey(key), cancellationToken);

    public Task RemoveAsync(string key, HttpContext httpContext, CancellationToken cancellationToken) => RemoveAsync(key, cancellationToken);

    /// <summary>The session this request's cookie names, read again: another instance may have refreshed it meanwhile.</summary>
    public Task<AuthenticationTicket?> ReloadAsync(HttpContext context) =>
        context.Items[KeyItem] is string key ? ReadAsync(key, context.RequestAborted) : Task.FromResult<AuthenticationTicket?>(null);

    /// <summary>
    /// Whether the auth server ended this session: its own session (<c>sid</c>), or every session of the
    /// person (<c>sub</c>) that began before the mark.
    /// </summary>
    public async Task<bool> EndedAsync(ClaimsPrincipal principal, AuthenticationProperties properties, CancellationToken cancellationToken)
    {
        if (principal.FindFirstValue("sid") is { Length: > 0 } sid
            && await _cache.GetAsync(SidKey(sid), cancellationToken).ConfigureAwait(false) is not null)
        {
            return true;
        }

        if (principal.FindFirstValue("sub") is not { Length: > 0 } sub
            || await _cache.GetStringAsync(SubKey(sub), cancellationToken).ConfigureAwait(false) is not { } mark
            || !long.TryParse(mark, NumberStyles.Integer, CultureInfo.InvariantCulture, out var since))
        {
            return false;
        }

        var created = properties.Items.TryGetValue(CreatedItem, out var value)
            && long.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var seconds)
            ? seconds
            : 0;
        return since >= created;
    }

    /// <summary>
    /// Back-channel logout. A <c>sid</c> names one session at the auth server, so only the app's sessions
    /// from it end; only without one does <c>sub</c> end every session of the person (OIDC Back-Channel
    /// Logout 1.0, 2.4). The marks outlive any session they could end.
    /// </summary>
    public Task EndAsync(string? sid, string? sub, CancellationToken cancellationToken)
    {
        var options = new DistributedCacheEntryOptions { AbsoluteExpirationRelativeToNow = _maxAge };
        if (sid is { Length: > 0 })
        {
            return _cache.SetStringAsync(SidKey(sid), "1", options, cancellationToken);
        }

        return sub is { Length: > 0 }
            ? _cache.SetStringAsync(SubKey(sub), NowSeconds().ToString(CultureInfo.InvariantCulture), options, cancellationToken)
            : Task.CompletedTask;
    }

    private Task SaveAsync(string id, AuthenticationTicket ticket, CancellationToken cancellationToken)
    {
        var expires = ticket.Properties.ExpiresUtc is { } until ? until - _time.GetUtcNow() : _maxAge;
        var options = new DistributedCacheEntryOptions
        {
            AbsoluteExpirationRelativeToNow = expires > TimeSpan.FromSeconds(1) ? expires : TimeSpan.FromSeconds(1),
        };
        return _cache.SetAsync(SessionKey(id), _protector.Protect(TicketSerializer.Default.Serialize(ticket)), options, cancellationToken);
    }

    private async Task<AuthenticationTicket?> ReadAsync(string key, CancellationToken cancellationToken)
    {
        if (await _cache.GetAsync(SessionKey(key), cancellationToken).ConfigureAwait(false) is not { } stored)
        {
            return null;
        }

        try
        {
            return TicketSerializer.Default.Deserialize(_protector.Unprotect(stored));
        }
        catch (CryptographicException)
        {
            // Protected with keys this app no longer has: as good as gone.
            return null;
        }
    }

    private long NowSeconds() => _time.GetUtcNow().ToUnixTimeSeconds();
}
