using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using NextIdp;
using NextIdp.Webhooks;

namespace Microsoft.AspNetCore.Builder;

/// <summary>Receives Next-Identity Server's webhooks: Security Event Tokens pushed as RFC 8935 says.</summary>
public static partial class WebhookEndpoints
{
    /// <summary>
    /// Maps <c>POST pattern</c> for webhooks, open to every caller (a webhook carries no bearer token).
    /// Each one is checked with <see cref="IWebhookVerifier"/> and handed to <paramref name="handler"/>;
    /// the answer is 202 unless the handler sets another. A refusal is RFC 8935's 400 with <c>err</c>,
    /// which the server doesn't send again; keys that can't be fetched are 503, and a handler that
    /// throws 500, which it does. Needs <c>ClientId</c> (IDP_CLIENT_ID): throws here without it.
    /// </summary>
    public static IEndpointConventionBuilder MapNextIdpWebhook(
        this IEndpointRouteBuilder endpoints,
        string pattern,
        Func<NextIdpWebhook, HttpContext, Task> handler,
        TimeSpan? maxAge = null)
    {
        ArgumentNullException.ThrowIfNull(endpoints);
        ArgumentNullException.ThrowIfNull(handler);
        var services = endpoints.ServiceProvider;
        var settings = NextIdpSettings.ResolveOrThrow(
            services.GetRequiredService<IOptions<NextIdpOptions>>().Value,
            services.GetRequiredService<NextIdpParts>());
        if (settings.ClientId is null)
        {
            throw NextIdpException.Misconfiguration("MapNextIdpWebhook needs ClientId (IDP_CLIENT_ID): webhooks are addressed to it");
        }

        var verifier = services.GetRequiredService<IWebhookVerifier>();
        var logger = services.GetRequiredService<ILoggerFactory>().CreateLogger("NextIdp.Webhooks");
        var group = endpoints.MapGroup(pattern);
        group.MapPost(string.Empty, (RequestDelegate)(context => ReceiveAsync(context, verifier, handler, maxAge, logger)))
            .AllowAnonymous()
            .ExcludeFromDescription();
        // Anything but a POST: 405 here, not the fallback policy's 401.
        group.Map(string.Empty, context =>
        {
            context.Response.StatusCode = StatusCodes.Status405MethodNotAllowed;
            context.Response.Headers.Allow = "POST";
            return Task.CompletedTask;
        }).AllowAnonymous().ExcludeFromDescription();
        return group;
    }

    private static async Task ReceiveAsync(
        HttpContext context,
        IWebhookVerifier verifier,
        Func<NextIdpWebhook, HttpContext, Task> handler,
        TimeSpan? maxAge,
        ILogger logger)
    {
        var request = context.Request;
        context.Response.Headers.CacheControl = "no-store";
        var body = request.ContentLength > WebhookVerifier.MaxBodyBytes
            ? null
            : await ReadAsync(request.Body, context.RequestAborted).ConfigureAwait(false);
        if (body is null)
        {
            await RefuseAsync(context, WebhookVerifier.Refused(WebhookErrors.InvalidRequest, "The body is too large.")).ConfigureAwait(false);
            return;
        }

        NextIdpWebhook webhook;
        try
        {
            webhook = await verifier.VerifyAsync(request.ContentType, body, maxAge, context.RequestAborted).ConfigureAwait(false);
        }
        catch (NextIdpException error) when (error.Code == NextIdpErrorCodes.InvalidWebhook)
        {
            await RefuseAsync(context, error).ConfigureAwait(false);
            return;
        }
        catch (NextIdpException error) when (error.Code == NextIdpErrorCodes.DiscoveryFailed)
        {
            WebhookUncheckable(logger, error.Code);
            context.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
            return;
        }

        context.Response.StatusCode = StatusCodes.Status202Accepted;
        await handler(webhook, context).ConfigureAwait(false);
    }

    /// <summary>The body, or null once it passes the webhook limit, whatever Content-Length said.</summary>
    private static async Task<byte[]?> ReadAsync(Stream body, CancellationToken cancellationToken)
    {
        using var buffer = new MemoryStream();
        var chunk = new byte[8 * 1024];
        int read;
        while ((read = await body.ReadAsync(chunk, cancellationToken).ConfigureAwait(false)) > 0)
        {
            if (buffer.Length + read > WebhookVerifier.MaxBodyBytes)
            {
                return null;
            }

            buffer.Write(chunk, 0, read);
        }

        return buffer.ToArray();
    }

    private static async Task RefuseAsync(HttpContext context, NextIdpException error)
    {
        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream))
        {
            writer.WriteStartObject();
            writer.WriteString("err", error.WebhookError);
            writer.WriteString("description", error.Message);
            writer.WriteEndObject();
        }

        context.Response.StatusCode = StatusCodes.Status400BadRequest;
        context.Response.ContentType = "application/json";
        context.Response.ContentLength = stream.Length;
        await context.Response.Body.WriteAsync(stream.ToArray(), context.RequestAborted).ConfigureAwait(false);
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "nextidp: {Code}: a webhook couldn't be checked")]
    private static partial void WebhookUncheckable(ILogger logger, string code);
}
