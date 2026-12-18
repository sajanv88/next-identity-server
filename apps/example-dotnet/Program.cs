// An ASP.NET Core app that signs people in through nextidp for .NET (packages/nextidp-dotnet),
// with its sessions in a store. The E2E suite plays it in features/15-dotnet.feature.
var builder = WebApplication.CreateBuilder(args);
var config = builder.Configuration;

builder.Services.AddRazorPages();
builder.Services.AddDistributedMemoryCache();
builder.Services
    .AddNextIdp(configure: idp =>
    {
        idp.Issuer = config["EXAMPLE_AUTH_SERVER_URL"] ?? "http://auth.localtest.me:3000";
        idp.ClientId = config["EXAMPLE_DOTNET_CLIENT_ID"];
        idp.ClientSecret = config["EXAMPLE_DOTNET_CLIENT_SECRET"];
        idp.AppUrl = config["EXAMPLE_DOTNET_URL"] ?? "http://dotnet.localtest.me:3008";
        idp.AllowHttp = true;
    })
    .AddSignIn(signIn => signIn.Userinfo = true)
    .AddDistributedSessionStore();

var app = builder.Build();
app.UseAuthentication();
app.UseAuthorization();
app.MapNextIdp();
app.MapGet("/api/health", () => Results.Text("""{"status":"ok"}""", "application/json"));
app.MapRazorPages();
app.Run();
