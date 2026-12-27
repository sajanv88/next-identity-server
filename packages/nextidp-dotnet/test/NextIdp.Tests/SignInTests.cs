using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.Caching.Distributed;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Time.Testing;
using NextIdp.AspNetCore;
using NextIdp.AspNetCore.SignIn;

namespace NextIdp.Tests;

public sealed partial class SignInTests : IAsyncDisposable
{
    private readonly FakeIssuer _issuer = new(new FakeTimeProvider(DateTimeOffset.UtcNow));
    private readonly List<string?> _apiAuthorizations = [];
    private readonly List<WebApplication> _apps = [];

    private static CancellationToken Cancel => TestContext.Current.CancellationToken;

    public async ValueTask DisposeAsync()
    {
        foreach (var app in _apps)
        {
            await app.DisposeAsync();
        }

        _issuer.Dispose();
    }

    [Fact]
    public async Task SignsInWithAPushedRequestAndComesBack()
    {
        var browser = await StartAsync();
        var start = await browser.GetAsync("/auth/login?returnTo=/me");
        Assert.Equal(HttpStatusCode.Found, start.StatusCode);
        var authorize = start.Headers.Location!;
        Assert.StartsWith($"{FakeIssuer.Issuer}/authorize?", authorize.ToString(), StringComparison.Ordinal);
        Assert.Equal(["client_id", "request_uri"], QueryHelpers.ParseQuery(authorize.Query).Keys.Order(StringComparer.Ordinal));

        var pushed = _issuer.LastPush;
        Assert.Equal("code", pushed["response_type"]);
        Assert.False(pushed.TryGetValue("response_mode", out var mode) && mode != "query");
        Assert.Equal("S256", pushed["code_challenge_method"]);
        Assert.Equal("openid profile email offline_access", pushed["scope"]);
        Assert.Equal($"{FakeIssuer.AppUrl}/auth/callback", pushed["redirect_uri"]);
        Assert.True(pushed.ContainsKey("nonce") && pushed.ContainsKey("state"));
        Assert.DoesNotContain(pushed.Keys, key => key.StartsWith("x-client", StringComparison.Ordinal) || key == "client_secret");

        var back = await browser.GetAsync(_issuer.Authorize(authorize).PathAndQuery);
        Assert.Equal(HttpStatusCode.Redirect, back.StatusCode);
        Assert.Equal("/me", back.Headers.Location!.OriginalString);
        Assert.Contains(browser.CookieNames, name => name == "__Host-nextidp.session");

        var me = await browser.JsonAsync("/me");
        Assert.Equal(FakeIssuer.Subject, me.GetProperty("subject").GetString());
        Assert.Equal("ada.id-token@example.test", me.GetProperty("email").GetString());
        Assert.Equal(FakeIssuer.SessionId, me.GetProperty("sessionId").GetString());
        Assert.True(me.GetProperty("canRefresh").GetBoolean());
        Assert.Equal("openid profile email offline_access", me.GetProperty("scope").GetString());
    }

    [Fact]
    public async Task SignsInWithAnOrdinaryRequestWhenPushingIsOff()
    {
        var browser = await StartAsync(signIn: options => options.PushedAuthorization = PushedAuthorization.Off);
        var start = await browser.GetAsync("/auth/login");
        var query = QueryHelpers.ParseQuery(start.Headers.Location!.Query);
        Assert.False(query.ContainsKey("request_uri"));
        Assert.Equal(FakeIssuer.WebClientId, query["client_id"]);
        Assert.Equal(0, _issuer.Calls("/par"));
        Assert.Equal(HttpStatusCode.Redirect, (await browser.GetAsync(_issuer.Authorize(start.Headers.Location!).PathAndQuery)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await browser.GetAsync("/me")).StatusCode);
    }

    [Fact]
    public async Task AutoSignsInTheOrdinaryWayWhenTheServerDoesNotOfferPushing()
    {
        _issuer.Par = false;
        var browser = await StartAsync();
        var start = await browser.GetAsync("/auth/login");
        Assert.Equal(HttpStatusCode.Found, start.StatusCode);
        Assert.False(QueryHelpers.ParseQuery(start.Headers.Location!.Query).ContainsKey("request_uri"));
    }

    [Fact]
    public async Task RequiredPushingWithoutTheEndpointIsA503()
    {
        _issuer.Par = false;
        var browser = await StartAsync(signIn: options => options.PushedAuthorization = PushedAuthorization.Required);
        var start = await browser.GetAsync("/auth/login");
        Assert.Equal(HttpStatusCode.ServiceUnavailable, start.StatusCode);
        Assert.Null(start.Headers.Location);
    }

    [Fact]
    public async Task AFailedPushIsA503AndNeverAnOrdinarySignIn()
    {
        _issuer.ParBroken = true;
        var browser = await StartAsync();
        var start = await browser.GetAsync("/auth/login");
        Assert.Equal(HttpStatusCode.ServiceUnavailable, start.StatusCode);
        Assert.Null(start.Headers.Location);
        Assert.Equal("The sign-in service can't be reached. Try again in a moment.", await start.Content.ReadAsStringAsync(Cancel));
    }

    [Fact]
    public async Task AnUnreachableAuthServerIsA503()
    {
        _issuer.Down = true;
        var browser = await StartAsync();
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await browser.GetAsync("/auth/login")).StatusCode);
    }

    [Fact]
    public async Task PassesOnAnInvitationsCreatePrompt()
    {
        var browser = await StartAsync(signIn: options => options.PushedAuthorization = PushedAuthorization.Off);
        var start = await browser.GetAsync("/auth/login?prompt=create&login_hint=new@acme.test");
        var query = QueryHelpers.ParseQuery(start.Headers.Location!.Query);
        Assert.Equal("create", query["prompt"]);
        Assert.Equal("new@acme.test", query["login_hint"]);
    }

    [Fact]
    public async Task PassesOnPromptAndTheHintsAndNothingElse()
    {
        var browser = await StartAsync(signIn: options => options.PushedAuthorization = PushedAuthorization.Off);
        var start = await browser.GetAsync("/auth/login?prompt=login%20consent&login_hint=%20ada@acme.test%20&ui_locales=nl-BE%20en&organization=5D0C7A52-58A5-4C8E-9A35-2F6F0F7B1C01&scope=admin&foo=bar");
        var query = QueryHelpers.ParseQuery(start.Headers.Location!.Query);
        Assert.Equal("login consent", query["prompt"]);
        Assert.Equal("ada@acme.test", query["login_hint"]);
        Assert.Equal("nl-BE en", query["ui_locales"]);
        Assert.Equal("5d0c7a52-58a5-4c8e-9a35-2f6f0f7b1c01", query["organization"]);
        Assert.Equal("openid profile email offline_access", query["scope"]);
        Assert.False(query.ContainsKey("foo"));
    }

    [Theory]
    [InlineData("prompt=none")]
    [InlineData("prompt=login%20none")]
    [InlineData("prompt=create%20none")]
    [InlineData("ui_locales=not%20a%20%3Ctag%3E")]
    [InlineData("login_hint=%01")]
    [InlineData("organization=acme")]
    [InlineData("organization={5d0c7a52-58a5-4c8e-9a35-2f6f0f7b1c01}")]
    public async Task LeavesOutWhatIsNotAllowed(string parameter)
    {
        var browser = await StartAsync(signIn: options => options.PushedAuthorization = PushedAuthorization.Off);
        var query = QueryHelpers.ParseQuery((await browser.GetAsync($"/auth/login?{parameter}")).Headers.Location!.Query);
        Assert.False(query.ContainsKey(parameter.Split('=')[0]));
    }

    [Fact]
    public async Task PushesTheHintAndTheLocalesToo()
    {
        var browser = await StartAsync();
        await browser.GetAsync("/auth/login?login_hint=ada@acme.test&ui_locales=nl&organization=5d0c7a52-58a5-4c8e-9a35-2f6f0f7b1c01");
        Assert.Equal("ada@acme.test", _issuer.LastPush["login_hint"]);
        Assert.Equal("nl", _issuer.LastPush["ui_locales"]);
        Assert.Equal("5d0c7a52-58a5-4c8e-9a35-2f6f0f7b1c01", _issuer.LastPush["organization"]);
    }

    [Theory]
    [InlineData("//evil.example/steal")]
    [InlineData("https://evil.example/")]
    [InlineData("/\\evil.example")]
    [InlineData("/.//evil.example/login")]
    [InlineData("/a/..//evil.example/login")]
    [InlineData("/%2e%2e//evil.example/login")]
    public async Task ComesBackOnlyToAPathOfThisApp(string returnTo)
    {
        var browser = await StartAsync();
        var back = await SignInAsync(browser, $"/auth/login?returnTo={Uri.EscapeDataString(returnTo)}");
        Assert.Equal("/", back.Headers.Location!.OriginalString);
    }

    [Fact]
    public async Task ASignedOutPageViewGoesToSignInAndAPostIsA401()
    {
        var browser = await StartAsync();
        var view = await browser.GetAsync("/me?tab=2");
        Assert.Equal(HttpStatusCode.Redirect, view.StatusCode);
        Assert.Equal("/auth/login?returnTo=%2Fme%3Ftab%3D2", view.Headers.Location!.OriginalString);
        Assert.Equal(HttpStatusCode.Unauthorized, (await browser.PostAsync("/me", [])).StatusCode);
    }

    [Fact]
    public async Task FillsTheProfileFromUserinfo()
    {
        var browser = await StartAsync(signIn: options => options.Userinfo = true);
        await SignInAsync(browser);
        var me = await browser.JsonAsync("/me");
        Assert.Equal("ada@example.test", me.GetProperty("email").GetString());
        Assert.True(me.GetProperty("emailVerified").GetBoolean());
        Assert.Equal("Ada Lovelace", me.GetProperty("name").GetString());
        Assert.Equal("https://pictures.example.test/ada.png", me.GetProperty("picture").GetString());
        Assert.DoesNotContain(me.GetProperty("claims").EnumerateArray(), claim => claim.GetString() == "birthdate");
    }

    [Fact]
    public async Task UserinfoForSomeoneElseIsIgnoredAndTheSignInGoesAhead()
    {
        _issuer.UserinfoSubject = "user-2";
        var browser = await StartAsync(signIn: options => options.Userinfo = true);
        await SignInAsync(browser);
        var me = await browser.JsonAsync("/me");
        Assert.Equal("ada.id-token@example.test", me.GetProperty("email").GetString());
        Assert.False(me.GetProperty("emailVerified").GetBoolean());
    }

    [Fact]
    public async Task ADeniedSignInLandsOnTheErrorPath()
    {
        var browser = await StartAsync(signIn: options => options.ErrorPath = "/signed-out");
        var start = await browser.GetAsync("/auth/login");
        var back = await browser.GetAsync(_issuer.Authorize(start.Headers.Location!, deny: true).PathAndQuery);
        Assert.Equal($"{FakeIssuer.AppUrl}/signed-out?error=access_denied", back.Headers.Location!.ToString());
    }

    [Fact]
    public async Task AnAnswerForAnotherSignInIsAStateMismatch()
    {
        var browser = await StartAsync();
        var start = await browser.GetAsync("/auth/login");
        var callback = _issuer.Authorize(start.Headers.Location!).PathAndQuery;
        var tampered = QueryHelpers.AddQueryString("/auth/callback", new Dictionary<string, string?>
        {
            ["code"] = QueryHelpers.ParseQuery(new Uri(FakeIssuer.AppUrl + callback).Query)["code"],
            ["state"] = "not-this-browsers",
        });
        Assert.Equal($"{FakeIssuer.AppUrl}/?error=state_mismatch", (await browser.GetAsync(tampered)).Headers.Location!.ToString());
    }

    [Fact]
    public async Task ALostSignInCookieIsExpired()
    {
        var browser = await StartAsync();
        var start = await browser.GetAsync("/auth/login");
        var callback = _issuer.Authorize(start.Headers.Location!).PathAndQuery;
        var other = browser.Fresh();
        Assert.Equal($"{FakeIssuer.AppUrl}/?error=expired", (await other.GetAsync(callback)).Headers.Location!.ToString());
    }

    [Fact]
    public async Task AWrongNonceIsAnInvalidIdToken()
    {
        _issuer.WrongNonce = true;
        var browser = await StartAsync();
        Assert.Equal($"{FakeIssuer.AppUrl}/?error=invalid_id_token", (await SignInAsync(browser)).Headers.Location!.ToString());
        Assert.Equal(HttpStatusCode.Redirect, (await browser.GetAsync("/me")).StatusCode);
    }

    [Fact]
    public async Task AnIdTokenThatIsNotValidYetIsRefused()
    {
        _issuer.IdTokenClaims = claims => claims["nbf"] = _issuer.Time.GetUtcNow().ToUnixTimeSeconds() + 600;
        var browser = await StartAsync();
        var back = await SignInAsync(browser);
        Assert.Equal($"{FakeIssuer.AppUrl}/?error=invalid_id_token", back.Headers.Location!.ToString());
    }

    [Fact]
    public async Task ARefusedCodeIsTokenFailed()
    {
        var browser = await StartAsync(
            options => options.ClientSecret = "wrong",
            signIn: options => options.PushedAuthorization = PushedAuthorization.Off);
        Assert.Equal($"{FakeIssuer.AppUrl}/?error=token_failed", (await SignInAsync(browser)).Headers.Location!.ToString());
    }

    [Fact]
    public async Task ChecksEd25519IdTokens()
    {
        _issuer.IdTokenAlg = "Ed25519";
        var browser = await StartAsync();
        await SignInAsync(browser);
        Assert.Equal(HttpStatusCode.OK, (await browser.GetAsync("/me")).StatusCode);
    }

    [Fact]
    public async Task APublicClientSignsInWithItsClientIdOnly()
    {
        var browser = await StartAsync(options =>
        {
            options.ClientId = FakeIssuer.PublicClientId;
            options.ClientSecret = null;
        });
        await SignInAsync(browser);
        Assert.Equal(HttpStatusCode.OK, (await browser.GetAsync("/me")).StatusCode);
        Assert.All(_issuer.Requests.Where(request => request.Path is "/token" or "/par"), request => Assert.Null(request.Authorization));
    }

    [Fact]
    public async Task RefreshesAMinuteBeforeTheAccessTokenExpiresAndKeepsTheRotatedToken()
    {
        var browser = await StartAsync();
        await SignInAsync(browser);
        var first = (await browser.JsonAsync("/me")).GetProperty("accessToken").GetString();

        _issuer.Time.Advance(TimeSpan.FromMinutes(9.5));
        var second = (await browser.JsonAsync("/me")).GetProperty("accessToken").GetString();
        Assert.NotEqual(first, second);
        Assert.Equal(1, RefreshCalls());

        _issuer.Time.Advance(TimeSpan.FromSeconds(10));
        Assert.Equal(second, (await browser.JsonAsync("/me")).GetProperty("accessToken").GetString());
        _issuer.Time.Advance(TimeSpan.FromMinutes(9.5));
        Assert.NotEqual(second, (await browser.JsonAsync("/me")).GetProperty("accessToken").GetString());
        Assert.Equal(2, RefreshCalls());
    }

    [Fact]
    public async Task RequestsThatArriveTogetherShareOneRefresh()
    {
        var browser = await StartAsync();
        await SignInAsync(browser);
        _issuer.Time.Advance(TimeSpan.FromMinutes(9.5));
        _issuer.HoldTokenEndpoint = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var requests = Enumerable.Range(0, 4).Select(_ => browser.JsonAsync("/me")).ToList();
        while (RefreshCalls() == 0)
        {
            await Task.Delay(10, Cancel);
        }

        _issuer.HoldTokenEndpoint.SetResult();
        var tokens = (await Task.WhenAll(requests)).Select(me => me.GetProperty("accessToken").GetString()).Distinct().ToList();
        Assert.Single(tokens);
        Assert.Equal(1, RefreshCalls());
    }

    [Fact]
    public async Task ARefusedRefreshEndsTheSession()
    {
        var browser = await StartAsync();
        await SignInAsync(browser);
        _issuer.RefreshRefused = true;
        _issuer.Time.Advance(TimeSpan.FromMinutes(9.5));
        Assert.Equal(HttpStatusCode.Redirect, (await browser.GetAsync("/me")).StatusCode);
        Assert.DoesNotContain(browser.CookieNames, name => name == "__Host-nextidp.session");
    }

    [Fact]
    public async Task ARefreshThatGetsNoProperAnswerKeepsTheSession()
    {
        var browser = await StartAsync();
        await SignInAsync(browser);
        var first = (await browser.JsonAsync("/me")).GetProperty("accessToken").GetString();
        _issuer.RefreshBroken = true;
        _issuer.Time.Advance(TimeSpan.FromMinutes(9.5));
        Assert.Equal(first, (await browser.JsonAsync("/me")).GetProperty("accessToken").GetString());
    }

    [Fact]
    public async Task SigningOutRevokesTheRefreshTokenAndEndsTheSession()
    {
        var browser = await StartAsync();
        await SignInAsync(browser);
        var signOut = await browser.PostAsync("/auth/logout", [], FakeIssuer.AppUrl);
        Assert.Equal(HttpStatusCode.SeeOther, signOut.StatusCode);
        Assert.Equal($"{FakeIssuer.AppUrl}/", signOut.Headers.Location!.ToString());
        Assert.Single(_issuer.Revoked);
        Assert.Equal(HttpStatusCode.Redirect, (await browser.GetAsync("/me")).StatusCode);
    }

    [Fact]
    public async Task SigningOutEndsWhatRefreshSharingKeepsForAnOldCookie()
    {
        var browser = await StartAsync();
        await SignInAsync(browser);
        var old = browser.Copy();
        _issuer.Time.Advance(TimeSpan.FromMinutes(9.5));
        Assert.Equal(HttpStatusCode.OK, (await browser.GetAsync("/me")).StatusCode);
        Assert.Equal(1, RefreshCalls());

        await browser.PostAsync("/auth/logout", [], FakeIssuer.AppUrl);
        // The copy from before the refresh is due one, which sharing would answer with the refreshed session.
        Assert.Equal(HttpStatusCode.Redirect, (await old.GetAsync("/me")).StatusCode);
        Assert.Equal(1, RefreshCalls());
    }

    [Theory]
    [InlineData(null)]
    [InlineData("https://evil.example")]
    public async Task SignOutTakesFormsFromThisAppOnly(string? origin)
    {
        var browser = await StartAsync();
        await SignInAsync(browser);
        Assert.Equal(HttpStatusCode.Forbidden, (await browser.PostAsync("/auth/logout", [], origin)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await browser.GetAsync("/me")).StatusCode);
    }

    [Fact]
    public async Task SignsOutOfTheAuthServerToo()
    {
        var browser = await StartAsync();
        await SignInAsync(browser);
        var signOut = await browser.PostAsync("/auth/logout", new() { ["signOutOfIdp"] = "true" }, FakeIssuer.AppUrl);
        var target = signOut.Headers.Location!;
        Assert.StartsWith($"{FakeIssuer.Issuer}/end-session?", target.ToString(), StringComparison.Ordinal);
        var query = QueryHelpers.ParseQuery(target.Query);
        Assert.Equal($"{FakeIssuer.AppUrl}/", query["post_logout_redirect_uri"]);
        Assert.Equal(FakeIssuer.WebClientId, query["client_id"]);
        Assert.Equal(3, query["id_token_hint"].ToString().Split('.').Length);
    }

    [Fact]
    public async Task AsksForThePasswordAgainAfterASignOut()
    {
        var browser = await StartAsync(signIn: options =>
        {
            options.ReauthenticateAfterSignOut = true;
            options.PushedAuthorization = PushedAuthorization.Off;
        });
        await SignInAsync(browser);
        await browser.PostAsync("/auth/logout", [], FakeIssuer.AppUrl);
        Assert.Contains("__Secure-nextidp.signed-out", browser.CookieNamesAt("/auth/login"));

        var signUp = await browser.GetAsync("/auth/login?reauthenticate=false");
        Assert.False(QueryHelpers.ParseQuery(signUp.Headers.Location!.Query).ContainsKey("prompt"));
        Assert.Contains("__Secure-nextidp.signed-out", browser.CookieNamesAt("/auth/login"));

        var again = await browser.GetAsync("/auth/login");
        Assert.Equal("login", QueryHelpers.ParseQuery(again.Headers.Location!.Query)["prompt"]);
        Assert.DoesNotContain("__Secure-nextidp.signed-out", browser.CookieNamesAt("/auth/login"));
        Assert.False(QueryHelpers.ParseQuery((await browser.GetAsync("/auth/login")).Headers.Location!.Query).ContainsKey("prompt"));
    }

    [Fact]
    public async Task OnHttpTheCookiesHaveNoPrefix()
    {
        var browser = await StartAsync(options => options.AppUrl = "http://app.localhost:5000", baseUrl: "http://app.localhost:5000");
        await SignInAsync(browser);
        Assert.Contains("nextidp.session", browser.CookieNames);
    }

    [Fact]
    public async Task SendsThePersonsTokenToItsApiOnly()
    {
        var browser = await StartAsync();
        await SignInAsync(browser);
        var accessToken = (await browser.JsonAsync("/me")).GetProperty("accessToken").GetString();
        Assert.Equal(HttpStatusCode.OK, (await browser.GetAsync("/call?url=https://api.example.test/orders")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await browser.GetAsync("/call?url=https://elsewhere.example/orders")).StatusCode);
        Assert.Equal([$"Bearer {accessToken}", null], _apiAuthorizations);
    }

    [Fact]
    public async Task AnAppWithAnApiKeepsTheCookieForItsPagesWhicheverWasAddedFirst()
    {
        var browser = await StartAsync(withApi: true);
        Assert.Equal(HttpStatusCode.Redirect, (await browser.GetAsync("/me")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await browser.GetAsync("/api/orders")).StatusCode);
        await SignInAsync(browser);
        Assert.Equal(HttpStatusCode.OK, (await browser.GetAsync("/me")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await browser.GetAsync("/api/orders")).StatusCode);
    }

    [Fact]
    public async Task RefusesToStartWithoutWhatSignInNeeds()
    {
        var error = (await Assert.ThrowsAnyAsync<Exception>(() => StartAsync(options =>
        {
            options.ClientId = null;
            options.AppUrl = null;
        }))).ToString();
        Assert.Contains("ClientId (IDP_CLIENT_ID) is required to sign people in", error, StringComparison.Ordinal);
        Assert.Contains("AppUrl (IDP_APP_URL) is required to sign people in", error, StringComparison.Ordinal);
    }

    [Fact]
    public async Task RefusesBadSignInOptions()
    {
        var error = (await Assert.ThrowsAnyAsync<Exception>(() => StartAsync(signIn: options =>
        {
            options.BasePath = "/auth/";
            options.AfterSignIn = "https://evil.example";
        }))).ToString();
        Assert.Contains("BasePath", error, StringComparison.Ordinal);
        Assert.Contains("AfterSignIn", error, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("/orders?page=2", "/orders?page=2")]
    [InlineData("/a/../b", "/b")]
    [InlineData("orders", null)]
    [InlineData("//evil.example", null)]
    [InlineData("/\\evil.example", null)]
    [InlineData("/x\ny", null)]
    [InlineData("/.//evil.example/login", null)]
    [InlineData("/a/..//evil.example/login", null)]
    [InlineData("/%2e%2e//evil.example/login", null)]
    public void KeepsOnlyPathsOfThisApp(string value, string? expected) => Assert.Equal(expected, ReturnPath.Safe(value));

    [Fact]
    public void KnowsTheSignInErrorCodes()
    {
        Assert.True(NextIdpSignInErrors.IsSignInErrorCode("expired"));
        Assert.False(NextIdpSignInErrors.IsSignInErrorCode("<script>"));
        Assert.False(NextIdpSignInErrors.IsSignInErrorCode(null));
    }

    private int RefreshCalls() => _issuer.Requests.Count(request => request.Path == "/token" && request.Body.Contains("grant_type=refresh_token", StringComparison.Ordinal));

    private async Task<HttpResponseMessage> SignInAsync(Browser browser, string login = "/auth/login?returnTo=/me")
    {
        var start = await browser.GetAsync(login);
        Assert.Equal(HttpStatusCode.Found, start.StatusCode);
        return await browser.GetAsync(_issuer.Authorize(start.Headers.Location!).PathAndQuery);
    }

    private async Task<Browser> StartAsync(
        Action<NextIdpOptions>? configure = null,
        Action<NextIdpSignInOptions>? signIn = null,
        string baseUrl = FakeIssuer.AppUrl,
        bool withApi = false,
        IDistributedCache? store = null,
        IDataProtectionProvider? keys = null)
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Logging.ClearProviders();
        var nextIdp = builder.Services.AddFakeNextIdp(_issuer, options =>
        {
            options.ClientId = FakeIssuer.WebClientId;
            options.ClientSecret = FakeIssuer.WebClientSecret;
            options.AppUrl = FakeIssuer.AppUrl;
            configure?.Invoke(options);
        });
        if (withApi)
        {
            nextIdp.AddApi(api => api.ProtectAll = false);
        }

        nextIdp.AddSignIn(signIn);
        if (store is not null)
        {
            if (store is not MissingCache)
            {
                builder.Services.AddSingleton(store);
            }

            nextIdp.AddDistributedSessionStore();
        }

        if (keys is not null)
        {
            builder.Services.Replace(ServiceDescriptor.Singleton(keys));
        }
        builder.Services.AddAuthorization();
        builder.Services.AddHttpClient("orders")
            .AddNextIdpUserToken(["https://api.example.test"])
            .ConfigurePrimaryHttpMessageHandler(() => new Recorder(_apiAuthorizations));
        var app = builder.Build();
        _apps.Add(app);
        app.UseAuthentication();
        app.UseAuthorization();
        app.MapNextIdp();
        app.MapGet("/", () => "home");
        app.MapMethods("/me", ["GET", "POST"], async (HttpContext context) =>
        {
            var session = (await context.GetNextIdpSessionAsync())!;
            return Results.Json(new
            {
                session.Subject,
                session.Email,
                session.EmailVerified,
                session.Name,
                session.Picture,
                session.SessionId,
                session.AccessToken,
                session.Scope,
                session.CanRefresh,
                Claims = session.User.Claims.Select(claim => claim.Type).ToArray(),
            });
        }).RequireAuthorization();
        app.MapGet("/api/orders", (HttpContext context) => context.GetNextIdpToken()!.Subject).RequireScopes("orders:read");
        app.MapGet("/call", async (string url, IHttpClientFactory clients) =>
        {
            using var response = await clients.CreateClient("orders").GetAsync(url);
            return "called";
        });
        await app.StartAsync(Cancel);
        return new Browser(app.GetTestClient(), new Uri(baseUrl));
    }

    private sealed class Recorder(List<string?> authorizations) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            authorizations.Add(request.Headers.Authorization?.ToString());
            return Task.FromResult(Ok());
        }

        private static HttpResponseMessage Ok() => new(HttpStatusCode.OK);
    }

    /// <summary>A browser for the test server: keeps cookies, follows no redirects.</summary>
    private sealed class Browser(HttpClient client, Uri origin)
    {
        private readonly HttpClient _client = client;
        private readonly CookieContainer _cookies = new();

        public IEnumerable<string> CookieNames => CookieNamesAt("/");

        public string? CookieValue(string name) =>
            _cookies.GetCookies(new Uri(origin, "/")).FirstOrDefault(cookie => cookie.Name == name)?.Value;

        public IEnumerable<string> CookieNamesAt(string path) =>
            _cookies.GetCookies(new Uri(origin, path)).Select(cookie => cookie.Name);

        /// <summary>The same app in another browser, with no cookies.</summary>
        public Browser Fresh() => new(_client, origin);

        /// <summary>This browser's cookies, sent to another instance of the app.</summary>
        public Browser On(Browser other)
        {
            var moved = new Browser(other._client, origin);
            moved._cookies.Add(_cookies.GetAllCookies());
            return moved;
        }

        /// <summary>A copy of this browser's cookies as they are now, as someone who stole them would have.</summary>
        public Browser Copy() => On(this);

        public Task<HttpResponseMessage> GetAsync(string path) => SendAsync(HttpMethod.Get, path, null, null);

        public Task<HttpResponseMessage> PostAsync(string path, Dictionary<string, string> form, string? fromOrigin = null) =>
            SendAsync(HttpMethod.Post, path, form, fromOrigin);

        public async Task<JsonElement> JsonAsync(string path)
        {
            var response = await GetAsync(path);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            return JsonElement.Parse(await response.Content.ReadAsStringAsync(Cancel));
        }

        private async Task<HttpResponseMessage> SendAsync(HttpMethod method, string path, Dictionary<string, string>? form, string? fromOrigin)
        {
            var url = new Uri(origin, path);
            using var request = new HttpRequestMessage(method, url);
            if (_cookies.GetCookieHeader(url) is { Length: > 0 } cookie)
            {
                request.Headers.Add("Cookie", cookie);
            }

            if (form is not null)
            {
                request.Content = new FormUrlEncodedContent(form);
            }

            if (fromOrigin is not null)
            {
                request.Headers.Add("Origin", fromOrigin);
            }

            var response = await _client.SendAsync(request, Cancel);
            if (response.Headers.TryGetValues("Set-Cookie", out var values))
            {
                foreach (var value in values)
                {
                    _cookies.SetCookies(url, value);
                }
            }

            return response;
        }
    }
}
