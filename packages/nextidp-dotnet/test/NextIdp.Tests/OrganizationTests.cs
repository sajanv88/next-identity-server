using Microsoft.Extensions.DependencyInjection;
using NextIdp.Management;

namespace NextIdp.Tests;

public sealed class OrganizationTests : IDisposable
{
    private const string Id = FakeIssuer.OrganizationId;
    private const string Base = $"/organizations/{Id}";

    private readonly FakeIssuer _issuer = new();
    private readonly List<ServiceProvider> _providers = [];

    private static CancellationToken Cancel => TestContext.Current.CancellationToken;

    public void Dispose()
    {
        foreach (var provider in _providers)
        {
            provider.Dispose();
        }

        _issuer.Dispose();
    }

    [Fact]
    public async Task ManagesThePlatformsOrganizationsNamingWhoAsked()
    {
        var organizations = Start();
        var made = await organizations.CreateAsync(new NewOrganization { Id = Id, Name = "Acme", Domains = ["acme.test"] }, "platform-user-7", Cancel);
        var domain = Assert.Single(made.Domains);
        Assert.Equal("_next-identity.acme.test", domain.RecordName);
        Assert.True(domain.Verified);
        Assert.Equal(new DateTimeOffset(2026, 12, 19, 12, 0, 0, TimeSpan.Zero), made.CreatedAt);

        await organizations.RenameAsync(Id, "Acme Inc.", cancellationToken: Cancel);
        await organizations.SetDomainsAsync(Id, ["acme.test", "acme.example"], cancellationToken: Cancel);
        Assert.Equal(["acme.example"], (await organizations.VerifyDomainsAsync(Id, cancellationToken: Cancel)).Missing);
        Assert.Equal("Acme", (await organizations.GetAsync(Id, Cancel))?.Name);
        Assert.False(made.RequireSso);
        var changed = await organizations.UpdateSettingsAsync(Id, new OrganizationSettings { RequireSso = true, RequireTwoFactor = true }, cancellationToken: Cancel);
        Assert.True(changed.RequireSso);
        Assert.True(changed.RequireTwoFactor);
        var link = await organizations.CreateSetupLinkAsync(Id, "platform-user-7", Cancel);
        Assert.Equal(new Uri("https://auth.example.test/setup?token=nsl_x"), link.Url);
        Assert.Equal(new DateTimeOffset(2026, 12, 21, 10, 0, 0, TimeSpan.Zero), link.ExpiresAt);
        Assert.Equal(2, await organizations.EndSetupLinksAsync(Id, cancellationToken: Cancel));
        Assert.True(await organizations.DeleteAsync(Id, cancellationToken: Cancel));

        Assert.Equal(
        [
            ("POST", "/organizations", """{"id":"0b6d7e3a-1c2d-4e5f-9a8b-7c6d5e4f3a2b","name":"Acme","domains":["acme.test"]}""", "platform-user-7"),
            ("POST", $"{Base}/rename", """{"name":"Acme Inc."}""", null),
            ("POST", $"{Base}/domains", """{"domains":["acme.test","acme.example"]}""", null),
            ("POST", $"{Base}/verify-domains", "{}", null),
            ("GET", Base, null, null),
            ("POST", $"{Base}/settings", """{"requireSso":true,"requireTwoFactor":true}""", null),
            ("POST", $"{Base}/setup-link", "{}", "platform-user-7"),
            ("POST", $"{Base}/setup-link/end", "{}", null),
            ("POST", $"{Base}/delete", "{}", null),
        ],
            _issuer.OrganizationCalls);
        var asked = Assert.Single(_issuer.Requests, request => request.Path == "/token").Body;
        Assert.Contains("scope=organizations%3Amanage", asked, StringComparison.Ordinal);
    }

    [Fact]
    public async Task AnswersNoneForWhatItDoesNotHave()
    {
        var organizations = Start();
        const string Other = "9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a";
        Assert.Null(await organizations.GetAsync(Other, Cancel));
        Assert.False(await organizations.DeleteAsync(Other, cancellationToken: Cancel));
        Assert.Null(await organizations.FindAccountByEmailAsync(Id, "bo@elsewhere.test", Cancel));
        var gone = await Assert.ThrowsAsync<NextIdpManagementException>(() => organizations.ListAccountsAsync(Other, cancellationToken: Cancel));
        Assert.Equal(ManagementRefusals.NotFound, gone.Refusal);
    }

    [Fact]
    public async Task ActsOnManagedAccountsAtOnce()
    {
        var organizations = Start();
        var page = await organizations.ListAccountsAsync(Id, 2, Cancel);
        Assert.Equal((2, 2, 51), (page.Page, page.PageCount, page.Total));
        Assert.Equal("ada@acme.test", Assert.Single(page.Accounts).Email);
        Assert.Equal(FakeIssuer.Subject, (await organizations.FindAccountByIdAsync(Id, FakeIssuer.Subject, Cancel))?.Id);

        const string Acting = "platform-user-7";
        var until = new DateTimeOffset(2027, 1, 1, 0, 0, 0, TimeSpan.FromHours(1));
        await organizations.SignOutAsync(Id, FakeIssuer.Subject, Acting, Cancel);
        await organizations.DisableAsync(Id, FakeIssuer.Subject, until, "Left", Acting, Cancel);
        Assert.Equal(FakeIssuer.Subject, (await organizations.ResetTwoFactorAsync(Id, FakeIssuer.Subject, Acting, Cancel)).Id);
        var elsewhere = await Assert.ThrowsAsync<NextIdpManagementException>(() => organizations.EnableAsync(Id, FakeIssuer.Subject, Acting, Cancel));
        Assert.Equal(ManagementRefusals.DisabledElsewhere, elsewhere.Refusal);
        Assert.Equal(409, elsewhere.Status);

        Assert.Equal(
        [
            ("GET", $"{Base}/accounts?page=2", null, null),
            ("GET", $"{Base}/accounts/lookup?id=user-1", null, null),
            ("POST", $"{Base}/accounts/sign-out", """{"userId":"user-1"}""", Acting),
            ("POST", $"{Base}/accounts/disable", """{"userId":"user-1","until":"2026-12-31T23:00:00.000Z","reason":"Left"}""", Acting),
            ("POST", $"{Base}/accounts/reset-two-factor", """{"userId":"user-1"}""", Acting),
            ("POST", $"{Base}/accounts/enable", """{"userId":"user-1"}""", Acting),
        ],
            _issuer.OrganizationCalls);
        var asked = Assert.Single(_issuer.Requests, request => request.Path == "/token").Body;
        Assert.Contains("scope=organizations%3Aaccounts", asked, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ReadsAndChangesDirectorySyncWithItsScope()
    {
        var organizations = Start();
        var sync = await organizations.GetDirectoryAsync(Id, Cancel);
        Assert.Equal(new Uri($"{FakeIssuer.Issuer}/api/auth/scim/v2"), sync?.Url);
        Assert.Null(sync?.Token?.LastUsedAt);
        var made = await organizations.CreateDirectoryTokenAsync(Id, "platform-user-7", Cancel);
        Assert.Equal("scim_x", made.Token);
        Assert.Equal(new DateTimeOffset(2027, 12, 26, 10, 0, 0, TimeSpan.Zero), made.ExpiresAt);
        Assert.True(await organizations.RevokeDirectoryTokenAsync(Id, cancellationToken: Cancel));
        Assert.Null(await organizations.GetDirectoryAsync("9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a", Cancel));

        Assert.Equal(
        [
            ("GET", $"{Base}/scim", null, null),
            ("POST", $"{Base}/scim/token", "{}", "platform-user-7"),
            ("POST", $"{Base}/scim/token/revoke", "{}", null),
            ("GET", "/organizations/9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a/scim", null, null),
        ],
            _issuer.OrganizationCalls);
        var asked = Assert.Single(_issuer.Requests, request => request.Path == "/token").Body;
        Assert.Contains("scope=organizations%3Adirectory", asked, StringComparison.Ordinal);
    }

    [Fact]
    public async Task AsksForASetupLinkWithDirectorySync()
    {
        var organizations = Start();
        await organizations.CreateSetupLinkAsync(Id, directorySync: true, cancellationToken: Cancel);
        Assert.Equal([("POST", $"{Base}/setup-link", "{}", null)], _issuer.OrganizationCalls);
        var asked = Assert.Single(_issuer.Requests, request => request.Path == "/token").Body;
        var scope = Uri.UnescapeDataString(asked.Split('&').Single(part => part.StartsWith("scope=", StringComparison.Ordinal))[6..])
            .Replace('+', ' ');
        Assert.Equal(["organizations:directory", "organizations:manage"], scope.Split(' ').Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task ReadsTheGroupsItsDirectoryPushed()
    {
        var organizations = Start();
        var page = await organizations.ListGroupsAsync(Id, 2, Cancel);
        var group = Assert.Single(page.Groups);
        Assert.Equal(("Engineering", "ext-engineering", 3), (group.Name, group.ExternalId, group.Members));
        var members = await organizations.ListGroupMembersAsync(Id, FakeIssuer.GroupId, cancellationToken: Cancel);
        Assert.Equal("ada@acme.test", Assert.Single(members!.Accounts).Email);
        Assert.Equal("Engineering", members.Group.Name);
        var groups = await organizations.ListAccountGroupsAsync(Id, FakeIssuer.Subject, Cancel);
        Assert.Equal("Engineering", Assert.Single(groups!).Name);
        Assert.Null(await organizations.ListGroupMembersAsync(Id, "9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a", cancellationToken: Cancel));
        Assert.Null(await organizations.ListAccountGroupsAsync(Id, "someone-else", Cancel));
        var gone = await Assert.ThrowsAsync<NextIdpManagementException>(
            () => organizations.ListGroupsAsync("9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a", cancellationToken: Cancel));
        Assert.Equal(ManagementRefusals.NotFound, gone.Refusal);

        Assert.Equal(
            [$"{Base}/groups?page=2", $"{Base}/groups/{FakeIssuer.GroupId}/members", $"{Base}/accounts/{FakeIssuer.Subject}/groups"],
            _issuer.OrganizationCalls.Take(3).Select(call => call.Path));
        var asked = Assert.Single(_issuer.Requests, request => request.Path == "/token").Body;
        Assert.Contains("scope=organizations%3Aaccounts", asked, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(".")]
    [InlineData("..")]
    public async Task RefusesAnIdThatWouldMoveTheCallToAnotherPath(string bad)
    {
        var organizations = Start();
        await Assert.ThrowsAsync<ArgumentException>(() => organizations.ListAccountGroupsAsync(Id, bad, Cancel));
        await Assert.ThrowsAsync<ArgumentException>(() => organizations.ListGroupMembersAsync(bad, FakeIssuer.GroupId, cancellationToken: Cancel));
        var management = _providers[^1].GetRequiredService<INextIdpManagement>();
        await Assert.ThrowsAsync<ArgumentException>(() => management.GetRequestAsync(bad, Cancel));
        Assert.Empty(_issuer.OrganizationCalls);
        Assert.DoesNotContain(_issuer.Requests, request => request.Path == "/token");
    }

    [Fact]
    public void KeepsANewDirectoryTokenOutOfToString()
    {
        var made = new DirectoryToken { Url = new Uri("https://auth.example.test/api/auth/scim/v2"), Token = "scim_secret_value", ExpiresAt = DateTimeOffset.UnixEpoch };
        Assert.DoesNotContain("scim_secret_value", made.ToString(), StringComparison.Ordinal);
        Assert.Contains("[hidden]", made.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task RefusesAnActingUserItCouldNotSend()
    {
        var organizations = Start();
        var error = await Assert.ThrowsAsync<NextIdpException>(() => organizations.SignOutAsync(Id, FakeIssuer.Subject, "ada\r\nX-Evil: 1", Cancel));
        Assert.Equal(NextIdpErrorCodes.Misconfigured, error.Code);
        Assert.Empty(_issuer.OrganizationCalls);
    }

    [Fact]
    public void IsTheManagementClientsGroupAndInjectableByItself()
    {
        var services = new ServiceCollection();
        services.AddFakeNextIdp(_issuer).AddManagement();
        using var provider = services.BuildServiceProvider();
        Assert.Same(provider.GetRequiredService<INextIdpManagement>().Organizations, provider.GetRequiredService<INextIdpOrganizations>());
    }

    private INextIdpOrganizations Start()
    {
        var services = new ServiceCollection();
        services.AddFakeNextIdp(_issuer).AddManagement();
        var provider = services.BuildServiceProvider();
        _providers.Add(provider);
        Setup.ValidateOnStart(provider);
        return provider.GetRequiredService<INextIdpManagement>().Organizations;
    }
}
