using System.Net.Http.Headers;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.DataProtection.KeyManagement;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Caching.Distributed;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using NextIdp;
using NextIdp.AspNetCore;
using NextIdp.AspNetCore.SignIn;
using NextIdp.Keys;
using NextIdp.Tokens;

namespace Microsoft.Extensions.DependencyInjection;

/// <summary>Signs people in to an ASP.NET Core app with nextidp.</summary>
public static partial class NextIdpSignInExtensions
{
    private static readonly TimeSpan SignInTimeout = TimeSpan.FromMinutes(10);

    /// <summary>
    /// Adds sign-in: ASP.NET Core's cookie handler (<c>NextIdp.Cookies</c>, the default scheme when the
    /// app has none) and OpenID Connect handler (<c>NextIdp.OpenIdConnect</c>) set up with nextidp's
    /// defaults: code flow with PKCE, the claims under their OIDC names, tokens kept in the session and
    /// refreshed a minute before they expire. Map the routes with <c>app.MapNextIdp()</c>. Needs
    /// <c>ClientId</c> and <c>AppUrl</c> (IDP_CLIENT_ID, IDP_APP_URL), and <c>ClientSecret</c> for a
    /// confidential client.
    /// </summary>
    public static NextIdpBuilder AddSignIn(this NextIdpBuilder builder, Action<NextIdpSignInOptions>? configure = null)
    {
        ArgumentNullException.ThrowIfNull(builder);
        builder.Parts.SignIn = true;
        var services = builder.Services;
        var signIn = services.AddOptions<NextIdpSignInOptions>();
        if (configure is not null)
        {
            signIn.Configure(configure);
        }

        signIn.ValidateOnStart();
        services.TryAddEnumerable(ServiceDescriptor.Singleton<IValidateOptions<NextIdpSignInOptions>, NextIdpSignInOptionsValidator>());
        services.TryAddSingleton<SignInRequests>();
        services.TryAddSingleton<IdTokenHandler>();
        services.TryAddSingleton<SessionRefresher>();
        services.TryAddSingleton<SignInEvents>();
        services.TryAddSingleton<LogoutTokens>();
        services.AddHttpContextAccessor();
        services.TryAddEnumerable(ServiceDescriptor.Singleton<IHostedService, StartupCheck>());

        services.AddAuthentication()
            .AddCookie(NextIdpDefaults.CookieScheme)
            .AddOpenIdConnect(NextIdpDefaults.OpenIdConnectScheme, _ => { });
        services.AddOptions<CookieAuthenticationOptions>(NextIdpDefaults.CookieScheme)
            .Configure<SignInRequests, IOptions<NextIdpSignInOptions>, SessionRefresher>(ConfigureCookie);
        services.AddOptions<OpenIdConnectOptions>(NextIdpDefaults.OpenIdConnectScheme)
            .Configure<IServiceProvider>(ConfigureOpenIdConnect);
        services.PostConfigure<AuthenticationOptions>(options =>
        {
            if (options.DefaultScheme is null && options.DefaultAuthenticateScheme is null && options.DefaultChallengeScheme is null)
            {
                options.DefaultScheme = NextIdpDefaults.CookieScheme;
            }
        });
        return builder;
    }

    /// <summary>
    /// Keeps sessions in the app's <see cref="IDistributedCache"/> (Redis, SQL Server, Postgres; any
    /// provider), so the cookie holds only a key, and adds <c>POST {BasePath}/backchannel-logout</c>: the
    /// auth server can then end a session from its side. Each session is protected with Data Protection
    /// before it's stored. Goes after <c>AddSignIn()</c>; the app adds the cache itself, such as
    /// <c>AddStackExchangeRedisCache(...)</c>.
    /// </summary>
    public static NextIdpBuilder AddDistributedSessionStore(this NextIdpBuilder builder)
    {
        ArgumentNullException.ThrowIfNull(builder);
        if (!builder.Parts.SignIn)
        {
            throw new InvalidOperationException("nextidp: AddDistributedSessionStore() goes after AddSignIn().");
        }

        var services = builder.Services;
        services.TryAddSingleton(provider => new DistributedTicketStore(
            provider.GetService<IDistributedCache>() ?? throw new InvalidOperationException(
                "nextidp: AddDistributedSessionStore() needs an IDistributedCache. Add one, such as AddStackExchangeRedisCache(...), or AddDistributedMemoryCache() for a single instance."),
            provider.GetRequiredService<IDataProtectionProvider>(),
            provider.GetRequiredService<SignInRequests>(),
            provider.GetRequiredService<IOptions<NextIdpSignInOptions>>(),
            provider.GetRequiredService<TimeProvider>()));
        services.AddOptions<CookieAuthenticationOptions>(NextIdpDefaults.CookieScheme)
            .Configure<DistributedTicketStore>((options, store) => options.SessionStore = store);
        return builder;
    }

    /// <summary>
    /// Maps <c>GET {BasePath}/login</c> (<c>?returnTo=</c> a path of this app, <c>prompt</c>,
    /// <c>reauthenticate=false</c>, <c>login_hint</c>, <c>ui_locales</c>, <c>organization</c>) and <c>POST {BasePath}/logout</c>
    /// (<c>signOutOfIdp=true</c> for RP-initiated logout; forms from this app's own pages only), and with
    /// a store <c>POST {BasePath}/backchannel-logout</c>, the back-channel logout URI to register. The
    /// callback, <c>{BasePath}/callback</c>, is the redirect URI to register.
    /// </summary>
    public static IEndpointConventionBuilder MapNextIdp(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);
        return SignInEndpoints.Map(endpoints);
    }

    /// <summary>
    /// Sends the signed-in person's access token on this client's requests to its API, and on no
    /// other: to <paramref name="origins"/>, else the client's <c>BaseAddress</c>, else the origin of
    /// <c>Resource</c> (IDP_RESOURCE). A request made while nobody is signed in goes without one.
    /// </summary>
    public static IHttpClientBuilder AddNextIdpUserToken(this IHttpClientBuilder builder, IEnumerable<string>? origins = null)
    {
        ArgumentNullException.ThrowIfNull(builder);
        NextIdpServiceCollectionExtensions.RequireParts(builder.Services);
        builder.Services.AddHttpContextAccessor();
        NextIdpServiceCollectionExtensions.AddSettings(builder, null, null, origins);
        return builder.AddHttpMessageHandler(provider => new UserTokenHandler(
            NextIdpServiceCollectionExtensions.SettingsFor(provider, builder.Name),
            provider.GetRequiredService<IHttpContextAccessor>()));
    }

    private static void ConfigureCookie(
        CookieAuthenticationOptions options,
        SignInRequests requests,
        IOptions<NextIdpSignInOptions> signInOptions,
        SessionRefresher refresher)
    {
        var signIn = signInOptions.Value;
        var (_, https) = requests.Settings.RequireAppUrl();
        options.Cookie.Name = $"{(https ? "__Host-" : string.Empty)}{signIn.CookiePrefix}.session";
        options.Cookie.HttpOnly = true;
        options.Cookie.SameSite = SameSiteMode.Lax;
        options.Cookie.SecurePolicy = https ? CookieSecurePolicy.Always : CookieSecurePolicy.SameAsRequest;
        options.Cookie.Path = "/";
        options.ExpireTimeSpan = signIn.SessionMaxAge;
        options.SlidingExpiration = false;
        options.LoginPath = signIn.BasePath + "/login";
        options.ReturnUrlParameter = "returnTo";
        options.Events.OnValidatePrincipal = refresher.ValidateAsync;
        options.Events.OnRedirectToLogin = context =>
        {
            // A signed-out page view goes to sign in; anything else (a form post, a fetch) is a 401.
            if (HttpMethods.IsGet(context.Request.Method) || HttpMethods.IsHead(context.Request.Method))
            {
                context.Response.Redirect(signIn.BasePath + "/login?returnTo=" + Uri.EscapeDataString(context.Request.PathBase + context.Request.Path + context.Request.QueryString));
            }
            else
            {
                context.Response.StatusCode = StatusCodes.Status401Unauthorized;
            }

            return Task.CompletedTask;
        };
        options.Events.OnRedirectToAccessDenied = context =>
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return Task.CompletedTask;
        };
    }

    private static void ConfigureOpenIdConnect(OpenIdConnectOptions options, IServiceProvider services)
    {
        var requests = services.GetRequiredService<SignInRequests>();
        var signIn = services.GetRequiredService<IOptions<NextIdpSignInOptions>>().Value;
        var settings = requests.Settings;
        var (_, https) = settings.RequireAppUrl();

        options.Authority = settings.Issuer;
        options.RequireHttpsMetadata = settings.Issuer.StartsWith("https://", StringComparison.Ordinal);
        options.Backchannel = services.GetRequiredService<IHttpClientFactory>().CreateClient(NextIdpDefaults.HttpClientName);
        options.ClientId = settings.ClientId;
        options.ClientSecret = null;
        options.Resource = settings.Resource;
        options.SignInScheme = NextIdpDefaults.CookieScheme;
        options.SignOutScheme = NextIdpDefaults.CookieScheme;
        options.ResponseType = "code";
        options.ResponseMode = "query";
        options.UsePkce = true;
        options.Scope.Clear();
        foreach (var scope in settings.Scopes)
        {
            options.Scope.Add(scope);
        }

        options.CallbackPath = signIn.BasePath + "/callback";
        options.SignedOutCallbackPath = default;
        options.RemoteSignOutPath = default;
        options.SaveTokens = true;
        options.MapInboundClaims = false;
        options.GetClaimsFromUserInfoEndpoint = false;
        options.DisableTelemetry = true;
        options.PushedAuthorizationBehavior = signIn.PushedAuthorization switch
        {
            PushedAuthorization.Off => PushedAuthorizationBehavior.Disable,
            PushedAuthorization.Required => PushedAuthorizationBehavior.Require,
            _ => PushedAuthorizationBehavior.UseIfAvailable,
        };
        options.RemoteAuthenticationTimeout = SignInTimeout;
        options.TokenHandler = services.GetRequiredService<IdTokenHandler>();
        options.TokenValidationParameters.NameClaimType = "name";
        options.TokenValidationParameters.RoleClaimType = "role";
        options.EventsType = typeof(SignInEvents);
        // The callback is a top-level GET (response_mode=query), so Lax brings these back.
        foreach (var cookie in new[] { options.CorrelationCookie, options.NonceCookie })
        {
            cookie.SameSite = SameSiteMode.Lax;
            cookie.SecurePolicy = https ? CookieSecurePolicy.Always : CookieSecurePolicy.SameAsRequest;
        }
    }

    private sealed class UserTokenHandler(TokenHandlerSettings settings, IHttpContextAccessor accessor) : DelegatingHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            if (TokenHandlerSettings.OriginOf(request.RequestUri) is { } origin && settings.Origins.Contains(origin)
                && accessor.HttpContext is { } context
                && await context.GetNextIdpSessionAsync().ConfigureAwait(false) is { } session)
            {
                request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", session.AccessToken);
            }

            return await base.SendAsync(request, cancellationToken).ConfigureAwait(false);
        }
    }

    /// <summary>
    /// At startup: a session store's cache must be there, and with more than one replica every pod must
    /// share the Data Protection keys, or each refuses the others' cookies.
    /// </summary>
    private sealed partial class StartupCheck(
        IServiceProvider services,
        IOptions<KeyManagementOptions> keys,
        IHostEnvironment environment,
        ILogger<StartupCheck> logger) : IHostedService
    {
        public Task StartAsync(CancellationToken cancellationToken)
        {
            _ = services.GetService<DistributedTicketStore>();
            if (keys.Value.XmlRepository is null && !environment.IsDevelopment())
            {
                LogKeys(logger);
            }

            return Task.CompletedTask;
        }

        public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;

        [LoggerMessage(Level = LogLevel.Warning, Message = "nextidp: Data Protection keeps its keys on this machine only. With more than one replica, share them (PersistKeysToStackExchangeRedis, a mounted volume, blob storage), or each one refuses the others' session cookies.")]
        private static partial void LogKeys(ILogger logger);
    }
}
