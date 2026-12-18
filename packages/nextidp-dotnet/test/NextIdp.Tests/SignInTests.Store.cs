using System.Collections.Concurrent;
using System.Net;
using System.Text;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Caching.Distributed;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace NextIdp.Tests;

public sealed partial class SignInTests
{
    private readonly RecordingCache _store = new();

    [Fact]
    public async Task WithAStoreTheCookieHoldsOnlyAKeyAndTheStoreNoReadableToken()
    {
        var browser = await StartAsync(store: _store);
        await SignInAsync(browser);
        var accessToken = (await browser.JsonAsync("/me")).GetProperty("accessToken").GetString()!;

        var key = Assert.Single(_store.Keys, name => name.Contains(":session:", StringComparison.Ordinal));
        Assert.StartsWith($"nextidp:{FakeIssuer.WebClientId}:session:", key, StringComparison.Ordinal);
        var stored = Encoding.Latin1.GetString(_store.Get(key)!);
        Assert.DoesNotContain(accessToken, stored, StringComparison.Ordinal);
        Assert.DoesNotContain("ada.id-token@example.test", stored, StringComparison.Ordinal);
        Assert.True(browser.CookieValue("__Host-nextidp.session")!.Length < 1000);
    }

    [Fact]
    public async Task ASignOutRemovesTheStoredSessionSoACopiedCookieIsWorthNothing()
    {
        var browser = await StartAsync(store: _store);
        await SignInAsync(browser);
        var stolen = browser.Copy();
        var signedOut = await browser.PostAsync("/auth/logout", new(), FakeIssuer.AppUrl);
        Assert.Equal(HttpStatusCode.SeeOther, signedOut.StatusCode);
        Assert.Equal(HttpStatusCode.Redirect, (await stolen.GetAsync("/me")).StatusCode);
        Assert.DoesNotContain(_store.Keys, name => name.Contains(":session:", StringComparison.Ordinal));
    }

    [Fact]
    public async Task ABackchannelLogoutEndsTheSessionItNames()
    {
        var browser = await StartAsync(store: _store);
        await SignInAsync(browser);
        var answer = await browser.Fresh().PostAsync("/auth/backchannel-logout", new() { ["logout_token"] = _issuer.LogoutToken() });
        Assert.Equal(HttpStatusCode.OK, answer.StatusCode);
        Assert.Equal("no-store", answer.Headers.CacheControl?.ToString());
        Assert.Contains($"nextidp:{FakeIssuer.WebClientId}:ended-sid:{FakeIssuer.SessionId}", _store.Keys);

        Assert.Equal(HttpStatusCode.Redirect, (await browser.GetAsync("/me")).StatusCode);
        Assert.DoesNotContain(browser.CookieNames, name => name == "__Host-nextidp.session");
        Assert.DoesNotContain(_store.Keys, name => name.Contains(":session:", StringComparison.Ordinal));
    }

    [Fact]
    public async Task ALogoutTokenForAnotherSessionLeavesThisOne()
    {
        var browser = await StartAsync(store: _store);
        await SignInAsync(browser);
        var token = _issuer.LogoutToken(claims => claims["sid"] = "sid-elsewhere");
        Assert.Equal(HttpStatusCode.OK, (await browser.Fresh().PostAsync("/auth/backchannel-logout", new() { ["logout_token"] = token })).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await browser.GetAsync("/me")).StatusCode);
    }

    [Fact]
    public async Task ALogoutTokenWithOnlyASubEndsEverySessionOfThePersonThatBeganBefore()
    {
        var first = await StartAsync(store: _store);
        await SignInAsync(first);
        var second = first.Fresh();
        await SignInAsync(second);

        _issuer.Time.Advance(TimeSpan.FromSeconds(5));
        var token = _issuer.LogoutToken(claims => claims.Remove("sid"));
        Assert.Equal(HttpStatusCode.OK, (await first.Fresh().PostAsync("/auth/backchannel-logout", new() { ["logout_token"] = token })).StatusCode);
        Assert.Equal(HttpStatusCode.Redirect, (await first.GetAsync("/me")).StatusCode);
        Assert.Equal(HttpStatusCode.Redirect, (await second.GetAsync("/me")).StatusCode);

        _issuer.Time.Advance(TimeSpan.FromSeconds(5));
        var again = first.Fresh();
        await SignInAsync(again);
        Assert.Equal(HttpStatusCode.OK, (await again.GetAsync("/me")).StatusCode);
    }

    [Theory]
    [InlineData("forged")]
    [InlineData("another client")]
    [InlineData("another issuer")]
    [InlineData("expired")]
    [InlineData("no event")]
    [InlineData("a nonce")]
    [InlineData("an ID token's typ")]
    [InlineData("no sid and no sub")]
    [InlineData("no iat")]
    [InlineData("missing")]
    public async Task RefusesALogoutTokenThatDoesNotCheckOut(string flaw)
    {
        var browser = await StartAsync(store: _store);
        await SignInAsync(browser);
        var token = flaw switch
        {
            "forged" => _issuer.LogoutToken(forge: true),
            "another client" => _issuer.LogoutToken(claims => claims["aud"] = "another-client"),
            "another issuer" => _issuer.LogoutToken(claims => claims["iss"] = "https://evil.example.test"),
            "expired" => _issuer.LogoutToken(claims => claims["exp"] = _issuer.Time.GetUtcNow().ToUnixTimeSeconds() - 120),
            "no event" => _issuer.LogoutToken(claims => claims.Remove("events")),
            "a nonce" => _issuer.LogoutToken(claims => claims["nonce"] = "n-1"),
            "an ID token's typ" => _issuer.LogoutToken(typ: "JWT"),
            "no sid and no sub" => _issuer.LogoutToken(claims =>
            {
                claims.Remove("sid");
                claims.Remove("sub");
            }),
            "no iat" => _issuer.LogoutToken(claims => claims.Remove("iat")),
            _ => string.Empty,
        };

        var answer = await browser.Fresh().PostAsync("/auth/backchannel-logout", new() { ["logout_token"] = token });
        Assert.Equal(HttpStatusCode.BadRequest, answer.StatusCode);
        Assert.Equal("""{"error":"invalid_request"}""", await answer.Content.ReadAsStringAsync(Cancel));
        Assert.DoesNotContain(_store.Keys, name => name.Contains(":ended-", StringComparison.Ordinal));
        Assert.Equal(HttpStatusCode.OK, (await browser.GetAsync("/me")).StatusCode);
    }

    [Fact]
    public async Task AStoreThatFailsIsA500()
    {
        var browser = await StartAsync(store: _store);
        await SignInAsync(browser);
        _store.Broken = true;
        var answer = await browser.Fresh().PostAsync("/auth/backchannel-logout", new() { ["logout_token"] = _issuer.LogoutToken() });
        Assert.Equal(HttpStatusCode.InternalServerError, answer.StatusCode);
        Assert.Equal("""{"error":"server_error"}""", await answer.Content.ReadAsStringAsync(Cancel));
    }

    [Fact]
    public async Task WithoutAStoreThereIsNoBackchannelLogout()
    {
        var browser = await StartAsync();
        var answer = await browser.PostAsync("/auth/backchannel-logout", new() { ["logout_token"] = _issuer.LogoutToken() });
        Assert.Equal(HttpStatusCode.NotFound, answer.StatusCode);
    }

    [Fact]
    public async Task KeepsASessionAnotherInstanceRefreshedFirst()
    {
        var keys = new EphemeralDataProtectionProvider();
        var one = await StartAsync(store: _store, keys: keys);
        await SignInAsync(one);
        var two = one.On(await StartAsync(store: _store, keys: keys));
        _issuer.Time.Advance(TimeSpan.FromMinutes(9.5));

        // The second instance read the session, then the first refreshed it while the second's
        // refresh was on its way: the server rotated the token, so the second's is refused.
        string? refreshedByOne = null;
        _issuer.BeforeRefresh = async () => refreshedByOne = (await one.JsonAsync("/me")).GetProperty("accessToken").GetString();
        var seenByTwo = (await two.JsonAsync("/me")).GetProperty("accessToken").GetString();

        Assert.NotNull(refreshedByOne);
        Assert.Equal(refreshedByOne, seenByTwo);
        Assert.Equal(2, RefreshCalls());
        Assert.Contains(two.CookieNames, name => name == "__Host-nextidp.session");
    }

    [Fact]
    public async Task ARefusedRefreshStillEndsAStoredSessionNobodyRefreshed()
    {
        var browser = await StartAsync(store: _store);
        await SignInAsync(browser);
        _issuer.RefreshRefused = true;
        _issuer.Time.Advance(TimeSpan.FromMinutes(9.5));
        Assert.Equal(HttpStatusCode.Redirect, (await browser.GetAsync("/me")).StatusCode);
        Assert.DoesNotContain(_store.Keys, name => name.Contains(":session:", StringComparison.Ordinal));
    }

    [Fact]
    public async Task RefusesToStartWithAStoreButNoCache()
    {
        var error = await Assert.ThrowsAnyAsync<Exception>(() => StartAsync(store: new MissingCache()));
        Assert.Contains("needs an IDistributedCache", error.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void TheStoreGoesAfterSignIn()
    {
        var services = new ServiceCollection();
        var builder = services.AddFakeNextIdp(_issuer);
        var error = Assert.Throws<InvalidOperationException>(() => builder.AddDistributedSessionStore());
        Assert.Contains("after AddSignIn()", error.Message, StringComparison.Ordinal);
    }

    /// <summary>A cache in memory that remembers which keys were written, and can be made to fail.</summary>
    private sealed class RecordingCache : IDistributedCache
    {
        private readonly MemoryDistributedCache _cache = new(Options.Create(new MemoryDistributedCacheOptions()));
        private readonly ConcurrentDictionary<string, bool> _keys = new();

        public bool Broken { get; set; }

        public IEnumerable<string> Keys => _keys.Keys.Where(key => _cache.Get(key) is not null);

        public byte[]? Get(string key) => _cache.Get(key);

        public Task<byte[]?> GetAsync(string key, CancellationToken token = default) => _cache.GetAsync(key, token);

        public void Set(string key, byte[] value, DistributedCacheEntryOptions options) => SetAsync(key, value, options).GetAwaiter().GetResult();

        public Task SetAsync(string key, byte[] value, DistributedCacheEntryOptions options, CancellationToken token = default)
        {
            if (Broken)
            {
                throw new InvalidOperationException("The cache is down.");
            }

            _keys[key] = true;
            return _cache.SetAsync(key, value, options, token);
        }

        public void Refresh(string key) => _cache.Refresh(key);

        public Task RefreshAsync(string key, CancellationToken token = default) => _cache.RefreshAsync(key, token);

        public void Remove(string key) => _cache.Remove(key);

        public Task RemoveAsync(string key, CancellationToken token = default) => _cache.RemoveAsync(key, token);
    }

    /// <summary>Stands for "no cache registered": the test app registers nothing when it sees this.</summary>
    private sealed class MissingCache : IDistributedCache
    {
        public byte[]? Get(string key) => throw new NotSupportedException();

        public Task<byte[]?> GetAsync(string key, CancellationToken token = default) => throw new NotSupportedException();

        public void Refresh(string key) => throw new NotSupportedException();

        public Task RefreshAsync(string key, CancellationToken token = default) => throw new NotSupportedException();

        public void Remove(string key) => throw new NotSupportedException();

        public Task RemoveAsync(string key, CancellationToken token = default) => throw new NotSupportedException();

        public void Set(string key, byte[] value, DistributedCacheEntryOptions options) => throw new NotSupportedException();

        public Task SetAsync(string key, byte[] value, DistributedCacheEntryOptions options, CancellationToken token = default) =>
            throw new NotSupportedException();
    }
}
