using System.Security.Claims;
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.Net.Http.Headers;

namespace NextIdp.AspNetCore;

/// <summary>Options of nextidp's bearer handler; its settings are <see cref="NextIdpOptions"/>.</summary>
public sealed class NextIdpBearerOptions : AuthenticationSchemeOptions;

/// <summary>
/// Checks the bearer token of each request with <see cref="IAccessTokenVerifier"/>: JWTs against the
/// issuer's keys, opaque tokens by introspection. A refusal is answered with RFC 6750's challenge,
/// naming the scopes the route needs and the protected resource metadata; a token that can't be
/// checked (the keys or the introspection endpoint unreachable) with a 503, never a 401 and never a pass.
/// </summary>
internal sealed partial class NextIdpBearerHandler(
    IOptionsMonitor<NextIdpBearerOptions> options,
    ILoggerFactory logger,
    UrlEncoder encoder,
    IAccessTokenVerifier verifier,
    IOptions<NextIdpOptions> settings,
    NextIdpParts parts)
    : AuthenticationHandler<NextIdpBearerOptions>(options, logger, encoder)
{
    internal const string ScopesItem = "nextidp.scopes";
    internal const string InsufficientScopeItem = "nextidp.insufficient_scope";

    /// <inheritdoc />
    protected override async Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        var authorization = Request.Headers.Authorization.ToString();
        if (!authorization.StartsWith("Bearer", StringComparison.OrdinalIgnoreCase))
        {
            return AuthenticateResult.NoResult();
        }

        try
        {
            var token = await verifier.VerifyBearerAsync(authorization, cancellationToken: Context.RequestAborted).ConfigureAwait(false);
            Context.Features.Set(new NextIdpTokenFeature(token));
            return AuthenticateResult.Success(new AuthenticationTicket(PrincipalFor(token, Scheme.Name), Scheme.Name));
        }
        catch (NextIdpException error)
        {
            Context.Features.Set(new NextIdpRefusalFeature(error));
            if (error.IsTokenError)
            {
                LogRefused(Logger, error.Code);
            }
            else
            {
                LogUncheckable(Logger, error.Code);
            }

            return AuthenticateResult.Fail(error);
        }
    }

    /// <inheritdoc />
    protected override Task HandleChallengeAsync(AuthenticationProperties properties)
    {
        var refusal = Context.Features.Get<NextIdpRefusalFeature>()?.Error
            ?? new NextIdpException(NextIdpErrorCodes.MissingToken, "The request has no bearer token.", 401);
        return WriteAsync(refusal, ScopesOf(properties));
    }

    /// <inheritdoc />
    protected override Task HandleForbiddenAsync(AuthenticationProperties properties)
    {
        var scopes = ScopesOf(properties);
        if (!properties.Items.ContainsKey(InsufficientScopeItem))
        {
            Response.StatusCode = StatusCodes.Status403Forbidden;
            return Task.CompletedTask;
        }

        var missing = scopes.Where(scope => Context.GetNextIdpToken()?.Scopes.Contains(scope) != true).ToArray();
        return WriteAsync(
            new NextIdpException(NextIdpErrorCodes.InsufficientScope, $"The access token lacks: {string.Join(' ', missing)}.", 403),
            scopes);
    }

    internal static ClaimsPrincipal PrincipalFor(NextIdpToken token, string scheme)
    {
        var identity = new ClaimsIdentity(scheme, "sub", "role");
        foreach (var (name, value) in token.Claims)
        {
            if (value.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in value.EnumerateArray())
                {
                    Add(identity, name, item);
                }
            }
            else
            {
                Add(identity, name, value);
            }
        }

        return new ClaimsPrincipal(identity);
    }

    private static void Add(ClaimsIdentity identity, string name, JsonElement value)
    {
        var (text, type) = value.ValueKind switch
        {
            JsonValueKind.String => (value.GetString()!, ClaimValueTypes.String),
            JsonValueKind.Number => (value.GetRawText(), value.TryGetInt64(out _) ? ClaimValueTypes.Integer64 : ClaimValueTypes.Double),
            JsonValueKind.True or JsonValueKind.False => (value.GetRawText(), ClaimValueTypes.Boolean),
            JsonValueKind.Object or JsonValueKind.Array => (value.GetRawText(), "JSON"),
            _ => (null, null),
        };
        if (text is not null)
        {
            identity.AddClaim(new Claim(name, text, type));
        }
    }

    private static string[] ScopesOf(AuthenticationProperties properties) =>
        properties.Items.TryGetValue(ScopesItem, out var scopes) && scopes is not null
            ? scopes.Split(' ', StringSplitOptions.RemoveEmptyEntries)
            : [];

    private async Task WriteAsync(NextIdpException refusal, string[] scopes)
    {
        Response.Headers.CacheControl = "no-store";
        if (!refusal.IsTokenError)
        {
            Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
            await WriteBodyAsync("temporarily_unavailable", "The token can't be checked now.").ConfigureAwait(false);
            return;
        }

        var error = new NextIdpException(refusal.Code, refusal.Message, refusal.Status)
        {
            Scopes = scopes.Length > 0 ? scopes : refusal.Scopes,
            ResourceMetadata = refusal.ResourceMetadata ?? ResourceMetadataUrl(),
        };
        Response.StatusCode = BearerChallenge.StatusFor(error);
        Response.Headers.WWWAuthenticate = BearerChallenge.For(error);
        await WriteBodyAsync(error.Code, error.Message).ConfigureAwait(false);
    }

    private string? ResourceMetadataUrl()
    {
        try
        {
            return NextIdpSettings.ResolveOrThrow(settings.Value, parts).ResourceMetadata?.Url;
        }
        catch (NextIdpException)
        {
            return null;
        }
    }

    private async Task WriteBodyAsync(string code, string description)
    {
        // A gRPC client reads the status from the HTTP status code; a body would only confuse it.
        if (Request.ContentType?.StartsWith("application/grpc", StringComparison.OrdinalIgnoreCase) == true)
        {
            return;
        }

        Response.ContentType = "application/json";
        var writer = new Utf8JsonWriter(Response.BodyWriter);
        await using (writer.ConfigureAwait(false))
        {
            writer.WriteStartObject();
            writer.WriteString("error", code);
            writer.WriteString("error_description", description);
            writer.WriteEndObject();
        }
    }

    [LoggerMessage(Level = LogLevel.Debug, Message = "nextidp refused an access token: {Code}.")]
    private static partial void LogRefused(ILogger logger, string code);

    [LoggerMessage(Level = LogLevel.Error, Message = "nextidp couldn't check an access token: {Code}.")]
    private static partial void LogUncheckable(ILogger logger, string code);
}

/// <summary>The access token of the current request, once checked.</summary>
public sealed record NextIdpTokenFeature(NextIdpToken Token);

internal sealed record NextIdpRefusalFeature(NextIdpException Error);
