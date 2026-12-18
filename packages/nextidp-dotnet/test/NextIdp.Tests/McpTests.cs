using System.ComponentModel;
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using ModelContextProtocol.Client;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace NextIdp.Tests;

[McpServerToolType]
public sealed class OrderTools
{
    [McpServerTool(Name = "list_orders")]
    [Description("Lists the caller's orders through the billing API, as the caller.")]
    public static async Task<string> ListOrders(IHttpContextAccessor accessor, INextIdpTokens tokens, CancellationToken cancellationToken)
    {
        var token = accessor.HttpContext!.GetNextIdpToken()!;
        var billing = await tokens.ExchangeAsync(token.Raw, "https://billing.example.test", ["billing:read"], cancellationToken: cancellationToken);
        return $"{token.Subject}:{billing.Length > 0}";
    }
}

public sealed class McpTests : IAsyncDisposable
{
    private const string Resource = "https://mcp.example.test/mcp";
    private const string Metadata = "https://mcp.example.test/.well-known/oauth-protected-resource/mcp";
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

    private async Task<HttpClient> StartAsync()
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Logging.ClearProviders();
        builder.Services.AddFakeNextIdp(_issuer).AddApi(api =>
        {
            api.Audience = Resource;
            api.ResourceMetadata = new ResourceMetadataOptions { Scopes = ["orders:read"], Name = "Orders" };
        });
        builder.Services.AddMcpServer().WithHttpTransport().WithTools<OrderTools>();
        _app = builder.Build();
        _app.UseAuthentication();
        _app.UseAuthorization();
        _app.MapNextIdpResourceMetadata();
        _app.MapMcp("/mcp").RequireScopes("orders:read");
        await _app.StartAsync(Cancel);
        return _app.GetTestClient();
    }

    [Fact]
    public async Task Points_an_unauthenticated_client_at_the_metadata()
    {
        var client = await StartAsync();
        using var initialize = new StringContent(
            """{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}""",
            Encoding.UTF8,
            "application/json");

        using var response = await client.PostAsync(new Uri("/mcp", UriKind.Relative), initialize, Cancel);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Equal($"Bearer scope=\"orders:read\", resource_metadata=\"{Metadata}\"", response.Headers.WwwAuthenticate.ToString());

        using var metadata = await client.GetAsync(new Uri("/.well-known/oauth-protected-resource/mcp", UriKind.Relative), Cancel);
        var document = JsonElement.Parse(await metadata.Content.ReadAsStringAsync(Cancel));
        Assert.Equal(Resource, document.GetProperty("resource").GetString());
        Assert.Equal(FakeIssuer.Issuer, document.GetProperty("authorization_servers")[0].GetString());
        Assert.Equal("orders:read", document.GetProperty("scopes_supported")[0].GetString());
    }

    [Fact]
    public async Task Runs_a_tool_for_an_authorised_client_which_calls_on_as_the_person()
    {
        var http = await StartAsync();
        var token = _issuer.AccessToken(aud: Resource);
        var transport = new HttpClientTransport(
            new HttpClientTransportOptions
            {
                Endpoint = new Uri(http.BaseAddress!, "/mcp"),
                TransportMode = HttpTransportMode.StreamableHttp,
                AdditionalHeaders = new Dictionary<string, string> { ["Authorization"] = $"Bearer {token}" },
            },
            http,
            ownsHttpClient: false);
        await using var client = await McpClient.CreateAsync(transport, cancellationToken: Cancel);

        var tools = await client.ListToolsAsync(cancellationToken: Cancel);
        var result = await client.CallToolAsync("list_orders", new Dictionary<string, object?>(), cancellationToken: Cancel);

        Assert.Equal("list_orders", Assert.Single(tools).Name);
        Assert.Equal("user-1:True", Assert.IsType<TextContentBlock>(Assert.Single(result.Content)).Text);
        Assert.Contains("subject_token=", _issuer.Requests.Single(request => request.Path == "/token").Body, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Refuses_a_token_meant_for_another_API()
    {
        var client = await StartAsync();
        using var request = new HttpRequestMessage(HttpMethod.Post, "/mcp")
        {
            Content = new StringContent("{}", Encoding.UTF8, "application/json"),
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _issuer.AccessToken());

        using var response = await client.SendAsync(request, Cancel);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Contains("error=\"invalid_token\"", response.Headers.WwwAuthenticate.ToString(), StringComparison.Ordinal);
        Assert.Contains($"resource_metadata=\"{Metadata}\"", response.Headers.WwwAuthenticate.ToString(), StringComparison.Ordinal);
    }
}
