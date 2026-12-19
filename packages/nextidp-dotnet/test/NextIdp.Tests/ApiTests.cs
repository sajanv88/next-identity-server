using System.Net;
using System.Net.Http.Headers;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using NextIdp.AspNetCore;

namespace NextIdp.Tests;

[ApiController]
[Route("controller")]
[RequireScopes("orders:read")]
public sealed class OrdersController : ControllerBase
{
    [HttpGet("read")]
    public string Read() => User.FindFirstValue("sub")!;

    [HttpGet("write")]
    [RequireScopes("orders:write")]
    public string Write() => "written";

    [HttpGet("public")]
    [AllowAnonymous]
    public string Public() => "public";
}

public sealed class ApiTests : IAsyncDisposable
{
    private readonly FakeIssuer _issuer = new();
    private WebApplication? _app;

    private static CancellationToken Cancel => TestContext.Current.CancellationToken;

    public async ValueTask DisposeAsync()
    {
        if (_app is not null)
        {
            await _app.DisposeAsync();
        }

        _issuer.Dispose();
    }

    private async Task<HttpClient> StartAsync(Action<NextIdpApiOptions>? api = null)
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Logging.ClearProviders();
        builder.Services.AddFakeNextIdp(_issuer).AddApi(api);
        builder.Services.AddControllers().AddApplicationPart(typeof(OrdersController).Assembly);
        _app = builder.Build();
        _app.UseAuthentication();
        _app.UseAuthorization();
        _app.MapGet("/orders", (HttpContext context) => context.GetNextIdpToken()!.Subject).RequireScopes("orders:read");
        _app.MapGet("/plain", (ClaimsPrincipal user) => user.FindFirstValue("sub") ?? "anonymous");
        _app.MapGet("/open", () => "open").AllowAnonymous();
        var group = _app.MapGroup("/group").RequireScopes("orders:read");
        group.MapGet("/read", () => "read");
        group.MapGet("/write", () => "write").RequireScopes("orders:write");
        _app.MapControllers();
        if (api is not null)
        {
            var options = new NextIdpApiOptions();
            api(options);
            if (options.ResourceMetadata is not null)
            {
                _app.MapNextIdpResourceMetadata();
            }
        }

        await _app.StartAsync(Cancel);
        return _app.GetTestClient();
    }

    private static async Task<HttpResponseMessage> GetAsync(HttpClient client, string path, string? token = null)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        if (token is not null)
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        }

        return await client.SendAsync(request, Cancel);
    }

    private static async Task<JsonElement> BodyAsync(HttpResponseMessage response) =>
        JsonElement.Parse(await response.Content.ReadAsStringAsync(Cancel));

    [Fact]
    public async Task Lets_a_token_with_the_scope_through()
    {
        var client = await StartAsync();

        using var response = await GetAsync(client, "/orders", _issuer.AccessToken());

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("user-1", await response.Content.ReadAsStringAsync(Cancel));
    }

    [Fact]
    public async Task Challenges_a_request_without_a_token_naming_the_scopes_and_metadata()
    {
        var client = await StartAsync(api => api.ResourceMetadata = new ResourceMetadataOptions());

        using var response = await GetAsync(client, "/orders");

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Equal(
            "Bearer scope=\"orders:read\", resource_metadata=\"https://api.example.test/.well-known/oauth-protected-resource\"",
            response.Headers.WwwAuthenticate.ToString());
        Assert.Equal("missing_token", (await BodyAsync(response)).GetProperty("error").GetString());
        Assert.True(response.Headers.CacheControl!.NoStore);
    }

    [Fact]
    public async Task Refuses_an_invalid_token()
    {
        var client = await StartAsync();

        using var response = await GetAsync(client, "/orders", _issuer.AccessToken(forge: true));

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.StartsWith("Bearer error=\"invalid_token\", error_description=\"The access token didn't verify", response.Headers.WwwAuthenticate.ToString(), StringComparison.Ordinal);
        Assert.EndsWith(", scope=\"orders:read\"", response.Headers.WwwAuthenticate.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Answers_403_with_insufficient_scope()
    {
        var client = await StartAsync();

        using var response = await GetAsync(client, "/group/write", _issuer.AccessToken());

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Equal(
            "Bearer error=\"insufficient_scope\", error_description=\"The access token lacks: orders:write.\", scope=\"orders:read orders:write\"",
            response.Headers.WwwAuthenticate.ToString());
        Assert.Equal("insufficient_scope", (await BodyAsync(response)).GetProperty("error").GetString());
    }

    [Fact]
    public async Task Adds_up_a_route_groups_and_an_endpoints_scopes()
    {
        var client = await StartAsync();
        var both = _issuer.AccessToken(claims => claims["scope"] = "orders:read orders:write");
        var writeOnly = _issuer.AccessToken(claims => claims["scope"] = "orders:write");

        using var read = await GetAsync(client, "/group/read", _issuer.AccessToken());
        using var write = await GetAsync(client, "/group/write", both);
        using var missing = await GetAsync(client, "/group/write", writeOnly);

        Assert.Equal(HttpStatusCode.OK, read.StatusCode);
        Assert.Equal(HttpStatusCode.OK, write.StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, missing.StatusCode);
    }

    [Fact]
    public async Task Adds_up_a_controllers_and_an_actions_scopes()
    {
        var client = await StartAsync();

        using var read = await GetAsync(client, "/controller/read", _issuer.AccessToken());
        using var write = await GetAsync(client, "/controller/write", _issuer.AccessToken());
        using var both = await GetAsync(client, "/controller/write", _issuer.AccessToken(claims => claims["scope"] = "orders:read orders:write"));
        using var open = await GetAsync(client, "/controller/public");

        Assert.Equal("user-1", await read.Content.ReadAsStringAsync(Cancel));
        Assert.Equal(HttpStatusCode.Forbidden, write.StatusCode);
        Assert.Contains("scope=\"orders:read orders:write\"", write.Headers.WwwAuthenticate.ToString(), StringComparison.Ordinal);
        Assert.Equal(HttpStatusCode.OK, both.StatusCode);
        Assert.Equal(HttpStatusCode.OK, open.StatusCode);
    }

    [Fact]
    public async Task Protects_every_endpoint_unless_its_anonymous()
    {
        var client = await StartAsync();

        using var refused = await GetAsync(client, "/plain");
        using var allowed = await GetAsync(client, "/plain", _issuer.AccessToken(claims => claims["scope"] = "nothing"));
        using var open = await GetAsync(client, "/open");

        Assert.Equal(HttpStatusCode.Unauthorized, refused.StatusCode);
        Assert.Equal("Bearer", refused.Headers.WwwAuthenticate.ToString());
        Assert.Equal("user-1", await allowed.Content.ReadAsStringAsync(Cancel));
        Assert.Equal(HttpStatusCode.OK, open.StatusCode);
    }

    [Fact]
    public async Task Leaves_endpoints_open_when_ProtectAll_is_off()
    {
        var client = await StartAsync(api => api.ProtectAll = false);

        using var plain = await GetAsync(client, "/plain");
        using var orders = await GetAsync(client, "/orders");

        Assert.Equal(HttpStatusCode.OK, plain.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, orders.StatusCode);
    }

    [Fact]
    public async Task Answers_503_when_the_token_cant_be_checked()
    {
        var client = await StartAsync();
        _issuer.KeysBroken = true;

        using var response = await GetAsync(client, "/orders", _issuer.AccessToken());

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Empty(response.Headers.WwwAuthenticate);
        Assert.Equal("temporarily_unavailable", (await BodyAsync(response)).GetProperty("error").GetString());
    }

    [Fact]
    public async Task Leaves_other_schemes_to_others()
    {
        var client = await StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/orders");
        request.Headers.Authorization = new AuthenticationHeaderValue("Basic", "dXNlcjpwYXNz");

        using var response = await client.SendAsync(request, Cancel);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Equal("missing_token", (await BodyAsync(response)).GetProperty("error").GetString());
    }

    [Fact]
    public async Task Serves_the_protected_resource_metadata()
    {
        var client = await StartAsync(api =>
        {
            api.Audience = "https://mcp.example.test/mcp";
            api.ResourceMetadata = new ResourceMetadataOptions { Scopes = ["orders:read", "offline_access"], Name = "Orders" };
        });
        const string path = "/.well-known/oauth-protected-resource/mcp";

        using var headRequest = new HttpRequestMessage(HttpMethod.Head, path);
        using var optionsRequest = new HttpRequestMessage(HttpMethod.Options, path);

        using var get = await client.GetAsync(new Uri(path, UriKind.Relative), Cancel);
        using var head = await client.SendAsync(headRequest, Cancel);
        using var options = await client.SendAsync(optionsRequest, Cancel);
        using var post = await client.PostAsync(new Uri(path, UriKind.Relative), null, Cancel);

        Assert.Equal(
            """{"resource":"https://mcp.example.test/mcp","authorization_servers":["https://auth.example.test"],"bearer_methods_supported":["header"],"scopes_supported":["orders:read"],"resource_name":"Orders"}""",
            await get.Content.ReadAsStringAsync(Cancel));
        Assert.Equal("*", get.Headers.GetValues("Access-Control-Allow-Origin").Single());
        Assert.Equal(HttpStatusCode.OK, head.StatusCode);
        Assert.Empty(await head.Content.ReadAsByteArrayAsync(Cancel));
        Assert.Equal(HttpStatusCode.NoContent, options.StatusCode);
        Assert.Equal(HttpStatusCode.MethodNotAllowed, post.StatusCode);
        Assert.Equal("GET, HEAD, OPTIONS", string.Join(", ", post.Content.Headers.Allow));
    }

    [Fact]
    public void Refuses_to_map_the_metadata_while_its_off()
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Logging.ClearProviders();
        builder.Services.AddFakeNextIdp(_issuer).AddApi();
        _app = builder.Build();

        var error = Assert.Throws<NextIdpException>(() => _app.MapNextIdpResourceMetadata());
        Assert.Equal(NextIdpErrorCodes.Misconfigured, error.Code);
    }
}
