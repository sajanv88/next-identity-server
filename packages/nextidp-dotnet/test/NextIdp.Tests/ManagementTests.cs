using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using NextIdp.Management;

namespace NextIdp.Tests;

public sealed class ManagementTests : IDisposable
{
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
    public async Task LooksAnAccountUpWithAReadTokenForTheApi()
    {
        var management = Start();
        var user = await management.FindUserByEmailAsync("ada@example.test", Cancel);
        Assert.NotNull(user);
        Assert.Equal(FakeIssuer.Subject, user.Id);
        Assert.Equal("Ada", user.Name);
        Assert.True(user.EmailVerified);
        Assert.Equal(ManagedUserStatus.Active, user.Status);
        Assert.Null(user.DisabledUntil);
        Assert.Null(user.LastActiveAt);
        Assert.Equal(new DateTimeOffset(2026, 1, 2, 3, 4, 5, TimeSpan.Zero), user.CreatedAt);

        var asked = Assert.Single(_issuer.Requests, request => request.Path == "/token").Body;
        Assert.Contains("scope=management%3Ausers.read", asked, StringComparison.Ordinal);
        Assert.Contains("resource=https%3A%2F%2Fauth.example.test%2Fapi%2Fauth%2Fmanagement", asked, StringComparison.Ordinal);

        Assert.Equal(FakeIssuer.Subject, (await management.FindUserByIdAsync(FakeIssuer.Subject, Cancel))?.Id);
        Assert.Null(await management.FindUserByEmailAsync("nobody@example.test", Cancel));
        Assert.Equal(1, _issuer.Calls("/token"));
    }

    [Fact]
    public async Task AsksForChangesThatWaitForAnAdmin()
    {
        var management = Start();
        var signOut = await management.SignOutAsync(FakeIssuer.Subject, Cancel);
        Assert.Equal(ManagedRequestAction.SignOut, signOut.Action);
        Assert.Equal(ManagedRequestStatus.Pending, signOut.Status);
        Assert.Equal(FakeIssuer.Subject, signOut.UserId);
        Assert.Null(signOut.DecidedAt);

        var until = new DateTimeOffset(2027, 1, 1, 0, 0, 0, TimeSpan.FromHours(1));
        var disable = await management.DisableAsync(FakeIssuer.Subject, until, "Chargeback", Cancel);
        Assert.Equal(ManagedRequestAction.Disable, disable.Action);
        Assert.Equal(until, disable.Until);
        Assert.Equal(ManagedRequestAction.Enable, (await management.EnableAsync(FakeIssuer.Subject, Cancel)).Action);

        var bodies = _issuer.ManagementBodies.Select(body => body.ToJsonString()).ToList();
        Assert.Equal(
        [
            """{"userId":"user-1"}""",
            """{"userId":"user-1","until":"2026-12-31T23:00:00.000Z","reason":"Chargeback"}""",
            """{"userId":"user-1"}""",
        ],
            bodies);
        Assert.Contains(_issuer.Requests, request => request.Path == "/token" && request.Body.Contains("scope=management%3Ausers.manage", StringComparison.Ordinal));
    }

    [Fact]
    public async Task ChecksBackOnOneRequestOrListsThem()
    {
        var management = Start();
        var filed = await management.DisableAsync(FakeIssuer.Subject, cancellationToken: Cancel);
        _issuer.Decide(filed.Id, ManagedRequestStatus.Denied, "Not without a ticket.");

        var decided = await management.GetRequestAsync(filed.Id, Cancel);
        Assert.NotNull(decided);
        Assert.Equal(ManagedRequestStatus.Denied, decided.Status);
        Assert.Equal("Not without a ticket.", decided.Note);
        Assert.NotNull(decided.DecidedAt);
        Assert.Null(await management.GetRequestAsync("req-99", Cancel));

        await management.SignOutAsync(FakeIssuer.Subject, Cancel);
        var page = await management.ListRequestsAsync(
            new ManagedRequestFilter
            {
                Status = ManagedRequestStatus.Denied,
                UserId = FakeIssuer.Subject,
                Since = new DateTimeOffset(2026, 12, 18, 10, 0, 0, TimeSpan.FromHours(2)),
                Page = 2,
            },
            Cancel);
        Assert.Equal("?status=denied&userId=user-1&since=2026-12-18T08%3A00%3A00.000Z&page=2", _issuer.LastManagementQuery);
        Assert.Equal(["req-2", "req-1"], page.Requests.Select(request => request.Id));
        Assert.Equal(2, page.Total);
        Assert.Equal(1, page.PageCount);

        await management.ListRequestsAsync(cancellationToken: Cancel);
        Assert.Equal(string.Empty, _issuer.LastManagementQuery);
    }

    [Fact]
    public async Task NamesARefusalWithoutTheToken()
    {
        var management = Start();
        var byAdmin = await Assert.ThrowsAsync<NextIdpManagementException>(() => management.EnableAsync("user-2", Cancel));
        Assert.Equal(ManagementRefusals.DisabledByAdmin, byAdmin.Refusal);
        Assert.Equal(NextIdpErrorCodes.ManagementRefused, byAdmin.Code);
        Assert.Equal(409, byAdmin.Status);
        Assert.Equal("The management API refused the call (disabled_by_admin): Refused: disabled_by_admin.", byAdmin.Message);

        var admin = await Assert.ThrowsAsync<NextIdpManagementException>(() => management.SignOutAsync("admin-1", Cancel));
        Assert.Equal(ManagementRefusals.AdminAccount, admin.Refusal);
        Assert.Equal(403, admin.Status);
    }

    [Fact]
    public async Task RenewsARefusedTokenOnce()
    {
        var management = Start();
        _issuer.RefuseNextManagementToken = true;
        Assert.NotNull(await management.FindUserByEmailAsync("ada@example.test", Cancel));
        Assert.Equal(2, _issuer.Calls("/token"));
        Assert.Equal(2, _issuer.Requests.Count(request => request.Path == "/api/auth/management/users"));
    }

    [Fact]
    public async Task SaysWhenTheApiDoesNotAnswer()
    {
        var management = Start();
        _issuer.ManagementDown = true;
        var error = await Assert.ThrowsAsync<NextIdpException>(() => management.FindUserByEmailAsync("ada@example.test", Cancel));
        Assert.Equal(NextIdpErrorCodes.ManagementUnavailable, error.Code);
        Assert.Equal("The management API didn't answer.", error.Message);
    }

    [Fact]
    public async Task UsesTheAddressItIsGiven()
    {
        var management = Start(options => options.Url = FakeIssuer.ManagementUrl + "/");
        Assert.NotNull(await management.FindUserByEmailAsync("ada@example.test", Cancel));
    }

    [Fact]
    public void RefusesToStartWithABadAddressOrWithoutTheClient()
    {
        var address = Assert.Throws<OptionsValidationException>(() => Start(options => options.Url = "ftp://auth.example.test"));
        Assert.Contains("the management Url must be an http(s) URL", address.Message, StringComparison.Ordinal);

        var client = Assert.ThrowsAny<Exception>(() => Start(configure: options => options.ClientSecret = null));
        Assert.Contains("ClientSecret", client.ToString(), StringComparison.Ordinal);
    }

    private INextIdpManagement Start(Action<NextIdpManagementOptions>? management = null, Action<NextIdpOptions>? configure = null)
    {
        var services = new ServiceCollection();
        services.AddFakeNextIdp(_issuer, configure).AddManagement(management);
        var provider = services.BuildServiceProvider();
        _providers.Add(provider);
        Setup.ValidateOnStart(provider);
        return provider.GetRequiredService<INextIdpManagement>();
    }
}
