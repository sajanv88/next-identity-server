using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using NextIdp;

namespace Microsoft.AspNetCore.Builder;

/// <summary>Serves an API's protected resource metadata (RFC 9728).</summary>
public static class ResourceMetadataEndpoints
{
    private static readonly string[] Methods = [HttpMethods.Get, HttpMethods.Head, HttpMethods.Options];

    /// <summary>
    /// Maps <c>/.well-known/oauth-protected-resource</c> followed by the audience's path: the resource,
    /// the issuer as its authorization server, the scopes and name from
    /// <see cref="NextIdpOptions.ResourceMetadata"/>. Public and the same for everyone, so any origin
    /// may read it (MCP clients in a browser fetch it too). Throws when the metadata isn't on.
    /// </summary>
    public static IEndpointConventionBuilder MapNextIdpResourceMetadata(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);
        var services = endpoints.ServiceProvider;
        var settings = NextIdpSettings.ResolveOrThrow(
            services.GetRequiredService<IOptions<NextIdpOptions>>().Value,
            services.GetRequiredService<NextIdpParts>());
        var metadata = settings.ResourceMetadata
            ?? throw NextIdpException.Misconfiguration("MapNextIdpResourceMetadata needs ResourceMetadata (IDP_RESOURCE_METADATA=true)");
        var document = Document(settings, metadata);

        var group = endpoints.MapGroup(metadata.Path);
        group.MapMethods(string.Empty, Methods, context => AnswerAsync(context, document)).AllowAnonymous().ExcludeFromDescription();
        group.Map(string.Empty, context =>
        {
            context.Response.StatusCode = StatusCodes.Status405MethodNotAllowed;
            context.Response.Headers.Allow = "GET, HEAD, OPTIONS";
            return Task.CompletedTask;
        }).AllowAnonymous().ExcludeFromDescription();
        return group;
    }

    private static Task AnswerAsync(HttpContext context, byte[] document)
    {
        var headers = context.Response.Headers;
        headers.AccessControlAllowOrigin = "*";
        headers.AccessControlAllowMethods = "GET, HEAD, OPTIONS";
        headers.AccessControlAllowHeaders = "*";
        if (HttpMethods.IsOptions(context.Request.Method))
        {
            context.Response.StatusCode = StatusCodes.Status204NoContent;
            return Task.CompletedTask;
        }

        headers.CacheControl = "public, max-age=3600";
        context.Response.ContentType = "application/json";
        context.Response.ContentLength = document.Length;
        return HttpMethods.IsHead(context.Request.Method)
            ? Task.CompletedTask
            : context.Response.Body.WriteAsync(document, context.RequestAborted).AsTask();
    }

    private static byte[] Document(NextIdpSettings settings, ResourceMetadataSettings metadata)
    {
        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream))
        {
            writer.WriteStartObject();
            writer.WriteString("resource", settings.Audience);
            writer.WriteStartArray("authorization_servers");
            writer.WriteStringValue(settings.Issuer);
            writer.WriteEndArray();
            writer.WriteStartArray("bearer_methods_supported");
            writer.WriteStringValue("header");
            writer.WriteEndArray();
            if (metadata.Scopes.Count > 0)
            {
                writer.WriteStartArray("scopes_supported");
                foreach (var scope in metadata.Scopes)
                {
                    writer.WriteStringValue(scope);
                }

                writer.WriteEndArray();
            }

            if (metadata.Name is { } name)
            {
                writer.WriteString("resource_name", name);
            }

            writer.WriteEndObject();
        }

        return stream.ToArray();
    }
}
