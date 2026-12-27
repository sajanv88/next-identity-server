using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace NextIdp.AspNetCore.SignIn;

/// <summary>
/// <c>GET {BasePath}/login</c>, <c>POST {BasePath}/logout</c>, and with a store
/// <c>POST {BasePath}/backchannel-logout</c>; the OpenID Connect handler answers the callback.
/// </summary>
internal static partial class SignInEndpoints
{
    private const string Unavailable = "The sign-in service can't be reached. Try again in a moment.";
    private static readonly TimeSpan SignedOutMarkerAge = TimeSpan.FromDays(30);

    public static RouteGroupBuilder Map(IEndpointRouteBuilder endpoints)
    {
        var options = endpoints.ServiceProvider.GetRequiredService<IOptions<NextIdpSignInOptions>>().Value;
        var group = endpoints.MapGroup(options.BasePath).AllowAnonymous().ExcludeFromDescription();
        group.MapGet("/login", LoginAsync);
        group.MapPost("/logout", LogoutAsync);
        if (endpoints.ServiceProvider.GetService<DistributedTicketStore>() is not null)
        {
            group.MapPost("/backchannel-logout", BackchannelLogoutAsync);
        }

        return group;
    }

    /// <summary>The marker of a sign-out: <c>__Secure-</c> on https, since its path is <c>BasePath</c>, which <c>__Host-</c> forbids.</summary>
    internal static string SignedOutCookie(NextIdpSignInOptions options, bool https) =>
        $"{(https ? "__Secure-" : string.Empty)}{options.CookiePrefix}.signed-out";

    private static async Task LoginAsync(HttpContext context)
    {
        var services = context.RequestServices;
        var requests = services.GetRequiredService<SignInRequests>();
        var options = services.GetRequiredService<IOptions<NextIdpSignInOptions>>().Value;
        var logger = services.GetRequiredService<ILoggerFactory>().CreateLogger(typeof(SignInEndpoints));
        var query = context.Request.Query;
        var (_, https) = requests.Settings.RequireAppUrl();
        var markerName = SignedOutCookie(options, https);
        var marked = context.Request.Cookies.ContainsKey(markerName);
        var prompt = ReturnPath.Prompt(query["prompt"]);
        var clearMarker = false;
        if (prompt is not null)
        {
            clearMarker = marked && prompt.Split(' ').Contains("login");
        }
        else if (marked && query["reauthenticate"] != "false")
        {
            prompt = options.ReauthenticateAfterSignOut ? "login" : null;
            clearMarker = true;
        }

        DiscoveryDocument document;
        try
        {
            document = await requests.DiscoveryAsync().ConfigureAwait(false);
        }
        catch (NextIdpException error)
        {
            LogUnavailable(logger, error.Code);
            await UnavailableAsync(context).ConfigureAwait(false);
            return;
        }

        if (options.PushedAuthorization == PushedAuthorization.Required && document.PushedAuthorizationRequestEndpoint is null)
        {
            LogUnavailable(logger, NextIdpErrorCodes.PushedAuthorizationFailed);
            await UnavailableAsync(context).ConfigureAwait(false);
            return;
        }

        if (clearMarker)
        {
            context.Response.Cookies.Delete(markerName, MarkerCookie(options, https));
        }

        var properties = new OpenIdConnectChallengeProperties
        {
            RedirectUri = ReturnPath.Safe(query["returnTo"]) ?? options.AfterSignIn,
            Prompt = prompt,
        };
        if (ReturnPath.LoginHint(query["login_hint"]) is { } hint)
        {
            properties.SetParameter(SignInEvents.LoginHintParameter, hint);
        }

        if (ReturnPath.UiLocales(query["ui_locales"]) is { } locales)
        {
            properties.SetParameter(SignInEvents.UiLocalesParameter, locales);
        }

        if (ReturnPath.Organization(query["organization"]) is { } organization)
        {
            properties.SetParameter(SignInEvents.OrganizationParameter, organization);
        }

        try
        {
            await context.ChallengeAsync(NextIdpDefaults.OpenIdConnectScheme, properties).ConfigureAwait(false);
        }
        catch (Exception error) when (!context.Response.HasStarted && error is not OperationCanceledException)
        {
            // Never an ordinary authorize request after a push that was asked for and failed.
            LogUnavailable(logger, error is NextIdpException failure ? failure.Code : NextIdpErrorCodes.DiscoveryFailed);
            context.Response.Clear();
            await UnavailableAsync(context).ConfigureAwait(false);
        }
    }

    private static async Task LogoutAsync(HttpContext context)
    {
        var requests = context.RequestServices.GetRequiredService<SignInRequests>();
        var options = context.RequestServices.GetRequiredService<IOptions<NextIdpSignInOptions>>().Value;
        var settings = requests.Settings;
        var (origin, https) = settings.RequireAppUrl();
        if (!string.Equals(context.Request.Headers.Origin.ToString(), origin, StringComparison.OrdinalIgnoreCase))
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }

        var form = context.Request.HasFormContentType
            ? await context.Request.ReadFormAsync(context.RequestAborted).ConfigureAwait(false)
            : null;
        var choice = form?["signOutOfIdp"].ToString();
        var signOutOfIdp = choice == "true" || (choice != "false" && options.SignOutOfIdp);

        var session = await context.AuthenticateAsync(NextIdpDefaults.CookieScheme).ConfigureAwait(false);
        var refreshToken = session.Properties?.GetTokenValue("refresh_token");
        var idToken = session.Properties?.GetTokenValue("id_token");
        await context.SignOutAsync(NextIdpDefaults.CookieScheme).ConfigureAwait(false);
        if (options.ReauthenticateAfterSignOut)
        {
            var marker = MarkerCookie(options, https);
            marker.MaxAge = SignedOutMarkerAge;
            context.Response.Cookies.Append(SignedOutCookie(options, https), "1", marker);
        }

        if (refreshToken is not null)
        {
            var newer = context.RequestServices.GetRequiredService<SessionRefresher>().EndShared(refreshToken);
            await requests.RevokeAsync(refreshToken).ConfigureAwait(false);
            foreach (var token in newer)
            {
                await requests.RevokeAsync(token).ConfigureAwait(false);
            }
        }

        var home = origin + options.AfterSignOut;
        var target = home;
        if (signOutOfIdp && idToken is not null)
        {
            try
            {
                if ((await requests.DiscoveryAsync().ConfigureAwait(false)).EndSessionEndpoint is { } endSession)
                {
                    // RP-initiated logout: the ID token names the session there and proves the request is ours.
                    target = QueryHelpers.AddQueryString(endSession, new Dictionary<string, string?>
                    {
                        ["id_token_hint"] = idToken,
                        ["client_id"] = settings.ClientId,
                        ["post_logout_redirect_uri"] = home,
                    });
                }
            }
            catch (NextIdpException)
            {
                target = home;
            }
        }

        context.Response.StatusCode = StatusCodes.Status303SeeOther;
        context.Response.Headers.Location = target;
    }

    /// <summary>
    /// The auth server ended a session (OIDC Back-Channel Logout 1.0): a POST from it, not a browser, so
    /// no Origin check; the signed logout token is the proof. 200 once the app's sessions from it are
    /// marked ended, 400 for a token that doesn't verify, 500 when the store fails.
    /// </summary>
    private static async Task BackchannelLogoutAsync(HttpContext context)
    {
        var services = context.RequestServices;
        var logger = services.GetRequiredService<ILoggerFactory>().CreateLogger(typeof(SignInEndpoints));
        string? token = null;
        if (context.Request.HasFormContentType)
        {
            try
            {
                token = (await context.Request.ReadFormAsync(context.RequestAborted).ConfigureAwait(false))["logout_token"].ToString();
            }
            catch (InvalidDataException)
            {
                token = null;
            }
        }

        if (string.IsNullOrEmpty(token))
        {
            await AnswerAsync(context, StatusCodes.Status400BadRequest, "invalid_request").ConfigureAwait(false);
            return;
        }

        (string? Sid, string? Sub) ended;
        try
        {
            ended = await services.GetRequiredService<LogoutTokens>().VerifyAsync(token).ConfigureAwait(false);
        }
        catch (NextIdpException error)
        {
            LogBackchannel(logger, error.Code);
            await AnswerAsync(context, StatusCodes.Status400BadRequest, "invalid_request").ConfigureAwait(false);
            return;
        }

        try
        {
            await services.GetRequiredService<DistributedTicketStore>().EndAsync(ended.Sid, ended.Sub, context.RequestAborted).ConfigureAwait(false);
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            LogBackchannel(logger, "store_failed");
            await AnswerAsync(context, StatusCodes.Status500InternalServerError, "server_error").ConfigureAwait(false);
            return;
        }

        await AnswerAsync(context, StatusCodes.Status200OK, null).ConfigureAwait(false);
    }

    private static Task AnswerAsync(HttpContext context, int status, string? error)
    {
        context.Response.StatusCode = status;
        context.Response.Headers.CacheControl = "no-store";
        if (error is null)
        {
            return Task.CompletedTask;
        }

        context.Response.ContentType = "application/json";
        return context.Response.WriteAsync($"{{\"error\":\"{error}\"}}", context.RequestAborted);
    }

    private static CookieOptions MarkerCookie(NextIdpSignInOptions options, bool https) => new()
    {
        Path = options.BasePath,
        HttpOnly = true,
        Secure = https,
        SameSite = SameSiteMode.Lax,
    };

    private static Task UnavailableAsync(HttpContext context)
    {
        context.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
        context.Response.ContentType = "text/plain; charset=utf-8";
        return context.Response.WriteAsync(Unavailable, context.RequestAborted);
    }

    [LoggerMessage(Level = LogLevel.Error, Message = "nextidp: sign-in can't start: {Code}")]
    private static partial void LogUnavailable(ILogger logger, string code);

    [LoggerMessage(Level = LogLevel.Warning, Message = "nextidp: a back-channel logout was refused: {Code}")]
    private static partial void LogBackchannel(ILogger logger, string code);
}
