using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Protocols.OpenIdConnect;
using Microsoft.IdentityModel.Tokens;

namespace NextIdp.AspNetCore.SignIn;

/// <summary>The codes a failed sign-in lands on <c>ErrorPath</c> with, as <c>?error=</c>: the npm package's.</summary>
public static class NextIdpSignInErrors
{
    /// <summary>The person chose Deny.</summary>
    public const string AccessDenied = "access_denied";

    /// <summary>The sign-in took more than 10 minutes, or its cookie was lost.</summary>
    public const string Expired = "expired";

    /// <summary>The answer wasn't for a sign-in this browser started.</summary>
    public const string StateMismatch = "state_mismatch";

    /// <summary>The auth server refused the code, or answered with another error.</summary>
    public const string TokenFailed = "token_failed";

    /// <summary>The ID token's signature, issuer, audience, expiry or nonce was wrong.</summary>
    public const string InvalidIdToken = "invalid_id_token";

    /// <summary>The refresh token was refused.</summary>
    public const string RefreshFailed = "refresh_failed";

    private static readonly HashSet<string> All = [AccessDenied, Expired, StateMismatch, TokenFailed, InvalidIdToken, RefreshFailed];

    /// <summary>Whether <paramref name="value"/> is one of these codes: check before explaining it on a page.</summary>
    public static bool IsSignInErrorCode(string? value) => value is not null && All.Contains(value);
}

/// <summary>
/// What nextidp does inside the OpenID Connect handler: the authorize request's parameters, the push
/// (PAR) and the code redemption with this client's own authentication, userinfo, and every failure
/// sent to <c>ErrorPath</c> with a code.
/// </summary>
internal sealed partial class SignInEvents(
    SignInRequests requests,
    IOptions<NextIdpSignInOptions> signInOptions,
    ILogger<SignInEvents> logger) : OpenIdConnectEvents
{
    public const string ScopeItem = ".nextidp.scope";
    public const string NonceItem = ".nextidp.nonce";
    public const string LoginHintParameter = "nextidp.login_hint";
    public const string UiLocalesParameter = "nextidp.ui_locales";
    public const string OrganizationParameter = "nextidp.organization";

    private const int MaxProfileValue = 1024;

    public override Task RedirectToIdentityProvider(RedirectContext context)
    {
        var message = context.ProtocolMessage;
        var redirectUri = requests.Settings.RequireAppUrl().Origin + signInOptions.Value.BasePath + "/callback";
        // The handler keeps this one for the code exchange: AppUrl's, never the request's Host header.
        message.RedirectUri = redirectUri;
        // Kept in the state, which is encrypted: the handler alone checks the nonce only when the ID
        // token names one it has a cookie for, so a token with another nonce would pass.
        context.Properties.Items[NonceItem] = message.Nonce;
        if (context.Properties.GetParameter<string>(LoginHintParameter) is { } hint)
        {
            message.LoginHint = hint;
        }

        if (context.Properties.GetParameter<string>(UiLocalesParameter) is { } locales)
        {
            message.UiLocales = locales;
        }

        if (context.Properties.GetParameter<string>(OrganizationParameter) is { } organization)
        {
            message.SetParameter("organization", organization);
        }

        return Task.CompletedTask;
    }

    public override async Task PushAuthorization(PushedAuthorizationContext context)
    {
        var document = await requests.DiscoveryAsync().ConfigureAwait(false);
        var endpoint = document.PushedAuthorizationRequestEndpoint
            ?? throw new NextIdpException(NextIdpErrorCodes.PushedAuthorizationFailed, "The auth server doesn't advertise pushed_authorization_request_endpoint.");
        var requestUri = await requests.PushAsync(endpoint, context.ProtocolMessage.Parameters, context.HttpContext.RequestAborted).ConfigureAwait(false);
        context.HandlePush(requestUri);
    }

    public override async Task AuthorizationCodeReceived(AuthorizationCodeReceivedContext context)
    {
        var request = context.TokenEndpointRequest
            ?? throw new SignInFailure(NextIdpSignInErrors.TokenFailed, "No code to redeem.");
        var answer = await requests.RedeemCodeAsync(
                request.Code,
                request.GetParameter("code_verifier"),
                request.RedirectUri,
                context.HttpContext.RequestAborted)
            .ConfigureAwait(false);
        var tokens = SessionTokens.From(answer)
            ?? throw new SignInFailure(NextIdpSignInErrors.TokenFailed, $"The token endpoint answered {answer.Status}{(answer.OAuthError() is { } error ? $" ({error})" : string.Empty)}.");
        if (tokens.IdToken is null)
        {
            throw new SignInFailure(NextIdpSignInErrors.InvalidIdToken, "No ID token came back: was openid asked for?");
        }

        if (tokens.Scope is { } scope)
        {
            context.Properties!.Items[ScopeItem] = scope;
        }

        context.HandleCodeRedemption(new OpenIdConnectMessage(answer.Data!.Value.GetRawText()));
    }

    public override async Task TokenValidated(TokenValidatedContext context)
    {
        var expected = context.Properties?.Items.TryGetValue(NonceItem, out var kept) == true ? kept : null;
        var issued = context.TokenEndpointResponse?.IdToken is { } idToken && new JsonWebToken(idToken).TryGetPayloadValue<string>("nonce", out var nonce)
            ? nonce
            : null;
        if (expected is null || issued is null || !CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(expected), Encoding.UTF8.GetBytes(issued)))
        {
            throw new SignInFailure(NextIdpSignInErrors.InvalidIdToken, "The ID token's nonce isn't this sign-in's.");
        }

        if (!signInOptions.Value.Userinfo
            || context.TokenEndpointResponse?.AccessToken is not { } accessToken
            || context.Principal?.Identity is not ClaimsIdentity identity
            || identity.FindFirst("sub")?.Value is not { } subject)
        {
            return;
        }

        try
        {
            var answer = await requests.UserinfoAsync(accessToken, context.HttpContext.RequestAborted).ConfigureAwait(false);
            if (answer is null)
            {
                return;
            }

            if (!answer.Ok || answer.String("sub") != subject)
            {
                LogUserinfo(logger, NextIdpErrorCodes.UserinfoFailed, answer.Ok ? "another subject" : $"status {answer.Status}");
                return;
            }

            ApplyProfile(identity, answer.Data!.Value);
        }
        catch (Exception error) when (error is HttpRequestException or NextIdpException)
        {
            LogUserinfo(logger, NextIdpErrorCodes.UserinfoFailed, "no answer");
        }
    }

    public override Task AccessDenied(AccessDeniedContext context)
    {
        Redirect(context.HttpContext, NextIdpSignInErrors.AccessDenied);
        context.HandleResponse();
        return Task.CompletedTask;
    }

    public override Task RemoteFailure(RemoteFailureContext context)
    {
        var code = CodeOf(context.Failure);
        LogSignInFailed(logger, code);
        Redirect(context.HttpContext, code);
        context.HandleResponse();
        return Task.CompletedTask;
    }

    /// <summary>Only email, email_verified, name and picture, 1 KB each; the email and its verification from one source.</summary>
    internal static void ApplyProfile(ClaimsIdentity identity, JsonElement profile)
    {
        if (Text(profile, "email") is { } email)
        {
            Replace(identity, "email", email);
            Remove(identity, "email_verified");
            if (profile.TryGetProperty("email_verified", out var verified) && verified.ValueKind is JsonValueKind.True or JsonValueKind.False)
            {
                identity.AddClaim(new Claim("email_verified", verified.GetBoolean() ? "true" : "false", ClaimValueTypes.Boolean));
            }
        }

        if (Text(profile, "name") is { } name)
        {
            Replace(identity, "name", name);
        }

        if (Text(profile, "picture") is { } picture)
        {
            Replace(identity, "picture", picture);
        }
    }

    internal static string CodeOf(Exception? failure) => failure switch
    {
        SignInFailure signIn => signIn.Code,
        null => NextIdpSignInErrors.TokenFailed,
        _ when failure.Message.Contains("Correlation failed", StringComparison.Ordinal) => NextIdpSignInErrors.Expired,
        _ when failure.Message.Contains("message.State", StringComparison.Ordinal) => NextIdpSignInErrors.StateMismatch,
        OpenIdConnectProtocolInvalidNonceException or OpenIdConnectProtocolInvalidAtHashException
            or OpenIdConnectProtocolInvalidCHashException or SecurityTokenException => NextIdpSignInErrors.InvalidIdToken,
        _ when failure.InnerException is { } inner => CodeOf(inner),
        _ => NextIdpSignInErrors.TokenFailed,
    };

    private void Redirect(HttpContext context, string code)
    {
        var target = requests.Settings.RequireAppUrl().Origin + QueryHelpers.AddQueryString(signInOptions.Value.ErrorPath, "error", code);
        context.Response.Redirect(target);
    }

    private static string? Text(JsonElement profile, string name) =>
        profile.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            && value.GetString() is { Length: > 0 and <= MaxProfileValue } text
            ? text
            : null;

    private static void Replace(ClaimsIdentity identity, string type, string value)
    {
        Remove(identity, type);
        identity.AddClaim(new Claim(type, value));
    }

    private static void Remove(ClaimsIdentity identity, string type)
    {
        foreach (var claim in identity.FindAll(type).ToList())
        {
            identity.RemoveClaim(claim);
        }
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "nextidp: sign-in failed: {Code}")]
    private static partial void LogSignInFailed(ILogger logger, string code);

    [LoggerMessage(Level = LogLevel.Warning, Message = "nextidp: {Code} ({Reason}); the sign-in goes ahead with the ID token's claims")]
    private static partial void LogUserinfo(ILogger logger, string code, string reason);
}

/// <summary>A sign-in that failed for a reason nextidp knows, with the code the browser lands with.</summary>
internal sealed class SignInFailure(string code, string message) : Exception(message)
{
    public string Code { get; } = code;
}
