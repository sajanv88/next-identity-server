using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Options;
using NextIdp.Http;

namespace NextIdp.Management;

/// <summary>
/// A service's side of Next-Identity Server's management API (an API of that server, not of OpenID
/// Connect). It looks accounts up at once, and asks for a sign-out, a disable or an enable, each of
/// which waits for an admin's approval: the answer is a request to check back on, not something done.
/// The service's own token (client credentials) is asked for per scope, kept, and renewed once if the
/// API refuses it. Refusals are <see cref="NextIdpManagementException"/>; no answer is
/// management_unavailable.
/// </summary>
public interface INextIdpManagement
{
    /// <summary>The organization API, for the platform's own client.</summary>
    INextIdpOrganizations Organizations { get; }

    /// <summary>An account by email, at once; null when there's none. Needs the read scope.</summary>
    Task<ManagedUser?> FindUserByEmailAsync(string email, CancellationToken cancellationToken = default);

    /// <summary>An account by id, at once; null when there's none. Needs the read scope.</summary>
    Task<ManagedUser?> FindUserByIdAsync(string id, CancellationToken cancellationToken = default);

    /// <summary>Asks for the account to be signed out everywhere. Waits for an admin: not done yet.</summary>
    Task<ManagedRequest> SignOutAsync(string userId, CancellationToken cancellationToken = default);

    /// <summary>
    /// Asks for the account to be disabled, until <paramref name="until"/> (within a year) or until
    /// enabled. <paramref name="reason"/> is for the admins who decide; the person never sees it. Waits
    /// for an admin.
    /// </summary>
    Task<ManagedRequest> DisableAsync(
        string userId,
        DateTimeOffset? until = null,
        string? reason = null,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Asks for a disabled account to be enabled. Waits for an admin. Refused for an account an admin
    /// disabled on the admin pages (disabled_by_admin), and one that isn't disabled (not_disabled).
    /// </summary>
    Task<ManagedRequest> EnableAsync(string userId, CancellationToken cancellationToken = default);

    /// <summary>One of this service's requests, as it stands now; null when there's none.</summary>
    Task<ManagedRequest?> GetRequestAsync(string id, CancellationToken cancellationToken = default);

    /// <summary>This service's requests, newest first, 50 a page.</summary>
    Task<ManagedRequestPage> ListRequestsAsync(ManagedRequestFilter? filter = null, CancellationToken cancellationToken = default);
}

/// <summary>
/// Next-Identity Server's organization API (ORGANIZATION_API=true), for the client an admin chose as
/// the platform on the server's Organizations screen; another client, or any before one is chosen, is
/// refused with not_the_platform. An organization the platform didn't create reads as none. Account
/// calls act at once, and only on accounts the organization manages: an email at one of its verified
/// domains, or below one, never an admin's. Each change takes <c>actingUser</c>, the platform's user who
/// asked, sent as X-Acting-User and recorded; the server trusts it for nothing else.
/// </summary>
public interface INextIdpOrganizations
{
    /// <summary>Creates one under the platform's id. Needs <see cref="OrganizationScopes.Manage"/>.</summary>
    Task<Organization> CreateAsync(NewOrganization organization, string? actingUser = null, CancellationToken cancellationToken = default);

    /// <summary>One of the platform's organizations; null when there's none.</summary>
    Task<Organization?> GetAsync(string id, CancellationToken cancellationToken = default);

    /// <summary>Renames it.</summary>
    Task<Organization> RenameAsync(string id, string name, string? actingUser = null, CancellationToken cancellationToken = default);

    /// <summary>Replaces its domains; the verified ones it keeps stay verified.</summary>
    Task<Organization> SetDomainsAsync(string id, IReadOnlyList<string> domains, string? actingUser = null, CancellationToken cancellationToken = default);

    /// <summary>Looks for each domain's DNS record now.</summary>
    Task<DomainCheck> VerifyDomainsAsync(string id, string? actingUser = null, CancellationToken cancellationToken = default);

    /// <summary>Changes its settings.</summary>
    Task<Organization> UpdateSettingsAsync(string id, OrganizationSettings settings, string? actingUser = null, CancellationToken cancellationToken = default);

    /// <summary>A new setup link, valid for 24 hours.</summary>
    Task<SetupLink> CreateSetupLinkAsync(string id, string? actingUser = null, CancellationToken cancellationToken = default);

    /// <summary>
    /// A new setup link, valid for 24 hours. With <paramref name="directorySync"/>, the setup page also offers
    /// directory sync: the link is asked for with the directory scope too.
    /// </summary>
    Task<SetupLink> CreateSetupLinkAsync(string id, bool directorySync, string? actingUser = null, CancellationToken cancellationToken = default);

    /// <summary>Ends every setup link it was given and the setup sessions they started; how many were live.</summary>
    Task<int> EndSetupLinksAsync(string id, string? actingUser = null, CancellationToken cancellationToken = default);

    /// <summary>Deletes it, with its company sign-in. False when there was none.</summary>
    Task<bool> DeleteAsync(string id, string? actingUser = null, CancellationToken cancellationToken = default);

    /// <summary>The accounts it manages, 50 a page. Needs <see cref="OrganizationScopes.Accounts"/>.</summary>
    Task<OrganizationAccountPage> ListAccountsAsync(string id, int? page = null, CancellationToken cancellationToken = default);

    /// <summary>An account it manages, by email; null when it manages none such.</summary>
    Task<ManagedUser?> FindAccountByEmailAsync(string id, string email, CancellationToken cancellationToken = default);

    /// <summary>An account it manages, by id; null when it manages none such.</summary>
    Task<ManagedUser?> FindAccountByIdAsync(string id, string userId, CancellationToken cancellationToken = default);

    /// <summary>Signs the account out everywhere, at once, and revokes its apps' tokens.</summary>
    Task<ManagedUser> SignOutAsync(string id, string userId, string? actingUser = null, CancellationToken cancellationToken = default);

    /// <summary>
    /// Disables the account at once, until <paramref name="until"/> (within a year) or until enabled.
    /// <paramref name="reason"/> is for the admins; the person never sees it.
    /// </summary>
    Task<ManagedUser> DisableAsync(
        string id,
        string userId,
        DateTimeOffset? until = null,
        string? reason = null,
        string? actingUser = null,
        CancellationToken cancellationToken = default);

    /// <summary>Enables an account this organization disabled (disabled_elsewhere for any other).</summary>
    Task<ManagedUser> EnableAsync(string id, string userId, string? actingUser = null, CancellationToken cancellationToken = default);

    /// <summary>Turns the account's two-factor off, so it sets it up again.</summary>
    Task<ManagedUser> ResetTwoFactorAsync(string id, string userId, string? actingUser = null, CancellationToken cancellationToken = default);

    /// <summary>
    /// Its directory sync: the SCIM URL and the token in force. Needs <see cref="OrganizationScopes.Directory"/>. Null when there's
    /// no such organization, or directory sync is off on the auth server.
    /// </summary>
    Task<DirectorySync?> GetDirectoryAsync(string id, CancellationToken cancellationToken = default);

    /// <summary>Makes its directory sync token, or replaces it: the one before stops at once.</summary>
    Task<DirectoryToken> CreateDirectoryTokenAsync(string id, string? actingUser = null, CancellationToken cancellationToken = default);

    /// <summary>Revokes its directory sync token; false when there was none.</summary>
    Task<bool> RevokeDirectoryTokenAsync(string id, string? actingUser = null, CancellationToken cancellationToken = default);

    /// <summary>The groups its directory pushed, by name, 50 a page. Needs <see cref="OrganizationScopes.Accounts"/>.</summary>
    Task<DirectoryGroupPage> ListGroupsAsync(string id, int? page = null, CancellationToken cancellationToken = default);

    /// <summary>A group and its managed members, 50 a page; null when it has no such group.</summary>
    Task<DirectoryGroupMembers?> ListGroupMembersAsync(string id, string groupId, int? page = null, CancellationToken cancellationToken = default);

    /// <summary>The groups an account it manages is in; null when it manages no such account.</summary>
    Task<IReadOnlyList<DirectoryGroup>?> ListAccountGroupsAsync(string id, string userId, CancellationToken cancellationToken = default);
}

/// <summary>Where the management API is.</summary>
public sealed class NextIdpManagementOptions
{
    /// <summary>
    /// The management API's address. Default: <c>{Issuer}/api/auth/management</c>, where
    /// Next-Identity Server serves it with MANAGEMENT_API=true.
    /// </summary>
    public string? Url { get; set; }
}

internal sealed class NextIdpManagementOptionsValidator : IValidateOptions<NextIdpManagementOptions>
{
    public ValidateOptionsResult Validate(string? name, NextIdpManagementOptions options) =>
        options.Url is null || NextIdpManagement.IsHttpUrl(options.Url)
            ? ValidateOptionsResult.Success
            : ValidateOptionsResult.Fail("nextidp is misconfigured: the management Url must be an http(s) URL.");
}

internal sealed class NextIdpManagement(
    INextIdpTokens tokens,
    IdpHttp http,
    IOptions<NextIdpOptions> options,
    IOptions<NextIdpManagementOptions> management,
    NextIdpParts parts) : INextIdpManagement, INextIdpOrganizations
{
    private const string Path = "/api/auth/management";
    private const string Unreadable = "The management API answered something unreadable.";
    private const int LongestActingUser = 200;

    private readonly Lazy<string> _url = new(() =>
        (management.Value.Url ?? NextIdpSettings.ResolveOrThrow(options.Value, parts).Issuer + Path).TrimEnd('/'));

    public INextIdpOrganizations Organizations => this;

    internal static bool IsHttpUrl(string url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) && (uri.Scheme == Uri.UriSchemeHttps || uri.Scheme == Uri.UriSchemeHttp);

    public Task<ManagedUser?> FindUserByEmailAsync(string email, CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrEmpty(email);
        return FindUserAsync("email", email, cancellationToken);
    }

    public Task<ManagedUser?> FindUserByIdAsync(string id, CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrEmpty(id);
        return FindUserAsync("id", id, cancellationToken);
    }

    public Task<ManagedRequest> SignOutAsync(string userId, CancellationToken cancellationToken = default) =>
        AskAsync("/users/sign-out", Body(userId), cancellationToken);

    public Task<ManagedRequest> DisableAsync(
        string userId,
        DateTimeOffset? until = null,
        string? reason = null,
        CancellationToken cancellationToken = default)
    {
        var body = Body(userId);
        if (until is { } date)
        {
            body["until"] = Iso(date);
        }

        if (!string.IsNullOrEmpty(reason))
        {
            body["reason"] = reason;
        }

        return AskAsync("/users/disable", body, cancellationToken);
    }

    public Task<ManagedRequest> EnableAsync(string userId, CancellationToken cancellationToken = default) =>
        AskAsync("/users/enable", Body(userId), cancellationToken);

    public async Task<ManagedRequest?> GetRequestAsync(string id, CancellationToken cancellationToken = default)
    {
        var path = $"/requests/{Segment(id)}";
        var answer = await CallAsync(
            ManagementScopes.Manage,
            (url, token) => http.GetAsync($"{url}{path}", cancellationToken, token),
            cancellationToken).ConfigureAwait(false);
        if (answer.Status == 404)
        {
            return null;
        }

        return answer.Ok ? RequestOf(Field(answer, "request")) : throw RefusalOf(answer);
    }

    public async Task<ManagedRequestPage> ListRequestsAsync(ManagedRequestFilter? filter = null, CancellationToken cancellationToken = default)
    {
        var query = new List<string>();
        if (filter?.Status is { Length: > 0 } status)
        {
            query.Add($"status={Uri.EscapeDataString(status)}");
        }

        if (filter?.UserId is { Length: > 0 } userId)
        {
            query.Add($"userId={Uri.EscapeDataString(userId)}");
        }

        if (filter?.Since is { } since)
        {
            query.Add($"since={Uri.EscapeDataString(Iso(since))}");
        }

        if (filter?.Page is { } page)
        {
            query.Add($"page={page.ToString(CultureInfo.InvariantCulture)}");
        }

        var suffix = query.Count > 0 ? "?" + string.Join('&', query) : string.Empty;
        var answer = await CallAsync(
            ManagementScopes.Manage,
            (url, token) => http.GetAsync($"{url}/requests{suffix}", cancellationToken, token),
            cancellationToken).ConfigureAwait(false);
        if (!answer.Ok)
        {
            throw RefusalOf(answer);
        }

        var data = Record(answer.Data);
        if (!data.TryGetProperty("requests", out var list) || list.ValueKind != JsonValueKind.Array)
        {
            throw Unread(answer.Status);
        }

        return new ManagedRequestPage
        {
            Requests = [.. list.EnumerateArray().Select(RequestOf)],
            Page = Number(data, "page"),
            PageCount = Number(data, "pageCount"),
            Total = Number(data, "total"),
        };
    }

    private async Task<ManagedUser?> FindUserAsync(string by, string value, CancellationToken cancellationToken)
    {
        var answer = await CallAsync(
            ManagementScopes.Read,
            (url, token) => http.GetAsync($"{url}/users?{by}={Uri.EscapeDataString(value)}", cancellationToken, token),
            cancellationToken).ConfigureAwait(false);
        if (answer.Status == 404)
        {
            return null;
        }

        return answer.Ok ? UserOf(Field(answer, "user")) : throw RefusalOf(answer);
    }

    private async Task<ManagedRequest> AskAsync(string path, JsonObject body, CancellationToken cancellationToken)
    {
        var json = body.ToJsonString();
        var answer = await CallAsync(
            ManagementScopes.Manage,
            (url, token) => http.PostJsonAsync(url + path, json, token, cancellationToken),
            cancellationToken).ConfigureAwait(false);
        return answer.Ok ? RequestOf(Field(answer, "request")) : throw RefusalOf(answer);
    }

    async Task<Organization> INextIdpOrganizations.CreateAsync(NewOrganization organization, string? actingUser, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(organization);
        ArgumentException.ThrowIfNullOrEmpty(organization.Id);
        var body = new JsonObject { ["id"] = organization.Id, ["name"] = organization.Name };
        if (organization.Domains is { } domains)
        {
            body["domains"] = new JsonArray([.. domains.Select(domain => JsonValue.Create(domain))]);
        }

        var answer = await ChangeAsync(OrganizationScopes.Manage, "/organizations", body, actingUser, cancellationToken).ConfigureAwait(false);
        return OrganizationOf(Field(answer, "organization"));
    }

    async Task<Organization?> INextIdpOrganizations.GetAsync(string id, CancellationToken cancellationToken)
    {
        var answer = await ReadAsync(OrganizationScopes.Manage, At(id), cancellationToken).ConfigureAwait(false);
        return answer is null ? null : OrganizationOf(Field(answer, "organization"));
    }

    async Task<Organization> INextIdpOrganizations.RenameAsync(string id, string name, string? actingUser, CancellationToken cancellationToken)
    {
        var answer = await ChangeAsync(OrganizationScopes.Manage, At(id, "/rename"), new JsonObject { ["name"] = name }, actingUser, cancellationToken)
            .ConfigureAwait(false);
        return OrganizationOf(Field(answer, "organization"));
    }

    async Task<Organization> INextIdpOrganizations.SetDomainsAsync(
        string id,
        IReadOnlyList<string> domains,
        string? actingUser,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(domains);
        var body = new JsonObject { ["domains"] = new JsonArray([.. domains.Select(domain => JsonValue.Create(domain))]) };
        var answer = await ChangeAsync(OrganizationScopes.Manage, At(id, "/domains"), body, actingUser, cancellationToken).ConfigureAwait(false);
        return OrganizationOf(Field(answer, "organization"));
    }

    async Task<DomainCheck> INextIdpOrganizations.VerifyDomainsAsync(string id, string? actingUser, CancellationToken cancellationToken)
    {
        var answer = await ChangeAsync(OrganizationScopes.Manage, At(id, "/verify-domains"), [], actingUser, cancellationToken).ConfigureAwait(false);
        var data = Record(answer.Data);
        var missing = data.TryGetProperty("missing", out var list) && list.ValueKind == JsonValueKind.Array
            ? [.. list.EnumerateArray().Select(item => item.GetString() ?? throw Unread(answer.Status))]
            : Array.Empty<string>();
        return new DomainCheck { Organization = OrganizationOf(Field(answer, "organization")), Missing = missing };
    }

    async Task<Organization> INextIdpOrganizations.UpdateSettingsAsync(
        string id,
        OrganizationSettings settings,
        string? actingUser,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(settings);
        var body = new JsonObject();
        if (settings.RequireSso is { } requireSso)
        {
            body["requireSso"] = requireSso;
        }

        if (settings.RequireTwoFactor is { } requireTwoFactor)
        {
            body["requireTwoFactor"] = requireTwoFactor;
        }

        var answer = await ChangeAsync(OrganizationScopes.Manage, At(id, "/settings"), body, actingUser, cancellationToken).ConfigureAwait(false);
        return OrganizationOf(Field(answer, "organization"));
    }

    Task<SetupLink> INextIdpOrganizations.CreateSetupLinkAsync(string id, string? actingUser, CancellationToken cancellationToken) =>
        ((INextIdpOrganizations)this).CreateSetupLinkAsync(id, false, actingUser, cancellationToken);

    async Task<SetupLink> INextIdpOrganizations.CreateSetupLinkAsync(string id, bool directorySync, string? actingUser, CancellationToken cancellationToken)
    {
        string[] scopes = directorySync ? [OrganizationScopes.Manage, OrganizationScopes.Directory] : [OrganizationScopes.Manage];
        var answer = await ChangeAsync(scopes, At(id, "/setup-link"), [], actingUser, cancellationToken).ConfigureAwait(false);
        var data = Record(answer.Data);
        return new SetupLink
        {
            Url = Uri.TryCreate(Text(data, "url"), UriKind.Absolute, out var url) ? url : throw Unread(answer.Status),
            ExpiresAt = Moment(data, "expiresAt") ?? throw Unread(answer.Status),
        };
    }

    async Task<int> INextIdpOrganizations.EndSetupLinksAsync(string id, string? actingUser, CancellationToken cancellationToken)
    {
        var answer = await ChangeAsync(OrganizationScopes.Manage, At(id, "/setup-link/end"), [], actingUser, cancellationToken).ConfigureAwait(false);
        return Number(Record(answer.Data), "ended");
    }

    async Task<bool> INextIdpOrganizations.DeleteAsync(string id, string? actingUser, CancellationToken cancellationToken)
    {
        try
        {
            await ChangeAsync(OrganizationScopes.Manage, At(id, "/delete"), [], actingUser, cancellationToken).ConfigureAwait(false);
            return true;
        }
        catch (NextIdpManagementException refused) when (refused.Refusal == ManagementRefusals.NotFound)
        {
            return false;
        }
    }

    async Task<OrganizationAccountPage> INextIdpOrganizations.ListAccountsAsync(string id, int? page, CancellationToken cancellationToken)
    {
        var suffix = page is { } number ? $"?page={number.ToString(CultureInfo.InvariantCulture)}" : string.Empty;
        var answer = await ReadAsync(OrganizationScopes.Accounts, At(id, $"/accounts{suffix}"), cancellationToken).ConfigureAwait(false)
            ?? throw new NextIdpManagementException(ManagementRefusals.NotFound, "There's no such organization.", 404);
        var data = Record(answer.Data);
        if (!data.TryGetProperty("accounts", out var list) || list.ValueKind != JsonValueKind.Array)
        {
            throw Unread(answer.Status);
        }

        return new OrganizationAccountPage
        {
            Accounts = [.. list.EnumerateArray().Select(UserOf)],
            Page = Number(data, "page"),
            PageCount = Number(data, "pageCount"),
            Total = Number(data, "total"),
        };
    }

    Task<ManagedUser?> INextIdpOrganizations.FindAccountByEmailAsync(string id, string email, CancellationToken cancellationToken)
    {
        ArgumentException.ThrowIfNullOrEmpty(email);
        return FindAccountAsync(id, "email", email, cancellationToken);
    }

    Task<ManagedUser?> INextIdpOrganizations.FindAccountByIdAsync(string id, string userId, CancellationToken cancellationToken)
    {
        ArgumentException.ThrowIfNullOrEmpty(userId);
        return FindAccountAsync(id, "id", userId, cancellationToken);
    }

    Task<ManagedUser> INextIdpOrganizations.SignOutAsync(string id, string userId, string? actingUser, CancellationToken cancellationToken) =>
        AccountAsync(id, "sign-out", Body(userId), actingUser, cancellationToken);

    Task<ManagedUser> INextIdpOrganizations.DisableAsync(
        string id,
        string userId,
        DateTimeOffset? until,
        string? reason,
        string? actingUser,
        CancellationToken cancellationToken)
    {
        var body = Body(userId);
        if (until is { } date)
        {
            body["until"] = Iso(date);
        }

        if (!string.IsNullOrEmpty(reason))
        {
            body["reason"] = reason;
        }

        return AccountAsync(id, "disable", body, actingUser, cancellationToken);
    }

    Task<ManagedUser> INextIdpOrganizations.EnableAsync(string id, string userId, string? actingUser, CancellationToken cancellationToken) =>
        AccountAsync(id, "enable", Body(userId), actingUser, cancellationToken);

    Task<ManagedUser> INextIdpOrganizations.ResetTwoFactorAsync(string id, string userId, string? actingUser, CancellationToken cancellationToken) =>
        AccountAsync(id, "reset-two-factor", Body(userId), actingUser, cancellationToken);

    private static string At(string id, string rest = "") => $"/organizations/{Segment(id)}{rest}";

    /// <summary>An id as one path segment. <c>.</c> and <c>..</c> survive escaping and would move the call to another path.</summary>
    private static string Segment(string id)
    {
        ArgumentException.ThrowIfNullOrEmpty(id);
        if (id is "." or "..")
        {
            throw new ArgumentException("An id must not be \".\" or \"..\".", nameof(id));
        }

        return Uri.EscapeDataString(id);
    }

    /// <summary>The X-Acting-User header, when there's someone to name.</summary>
    private static Dictionary<string, string>? ActingHeaders(string? actingUser)
    {
        var name = actingUser?.Trim();
        if (string.IsNullOrEmpty(name))
        {
            return null;
        }

        if (name.Length > LongestActingUser || name.Any(char.IsControl))
        {
            throw new NextIdpException(
                NextIdpErrorCodes.Misconfigured,
                "nextidp is misconfigured: actingUser must be at most 200 characters, without line breaks.");
        }

        return new Dictionary<string, string>(StringComparer.Ordinal) { ["X-Acting-User"] = name };
    }

    /// <summary>A change through the organization API; what it refused is thrown.</summary>
    private Task<IdpAnswer> ChangeAsync(string scope, string path, JsonObject body, string? actingUser, CancellationToken cancellationToken) =>
        ChangeAsync([scope], path, body, actingUser, cancellationToken);

    private async Task<IdpAnswer> ChangeAsync(string[] scopes, string path, JsonObject body, string? actingUser, CancellationToken cancellationToken)
    {
        var headers = ActingHeaders(actingUser);
        var json = body.ToJsonString();
        var answer = await CallAsync(
            scopes,
            (url, token) => http.PostJsonAsync(url + path, json, token, cancellationToken, headers),
            cancellationToken).ConfigureAwait(false);
        return answer.Ok ? answer : throw RefusalOf(answer);
    }

    /// <summary>A read through the organization API; null for a not_found.</summary>
    private async Task<IdpAnswer?> ReadAsync(string scope, string path, CancellationToken cancellationToken)
    {
        var answer = await CallAsync(
            scope,
            (url, token) => http.GetAsync(url + path, cancellationToken, token),
            cancellationToken).ConfigureAwait(false);
        if (answer.Status == 404)
        {
            return null;
        }

        return answer.Ok ? answer : throw RefusalOf(answer);
    }

    private async Task<ManagedUser?> FindAccountAsync(string id, string by, string value, CancellationToken cancellationToken)
    {
        var answer = await ReadAsync(OrganizationScopes.Accounts, At(id, $"/accounts/lookup?{by}={Uri.EscapeDataString(value)}"), cancellationToken)
            .ConfigureAwait(false);
        return answer is null ? null : UserOf(Field(answer, "account"));
    }

    private async Task<ManagedUser> AccountAsync(string id, string action, JsonObject body, string? actingUser, CancellationToken cancellationToken)
    {
        var answer = await ChangeAsync(OrganizationScopes.Accounts, At(id, $"/accounts/{action}"), body, actingUser, cancellationToken).ConfigureAwait(false);
        return UserOf(Field(answer, "account"));
    }

    /// <summary>A call with the service's token for <paramref name="scope"/>; a refused token is renewed once.</summary>
    private Task<IdpAnswer> CallAsync(string scope, Func<string, string, Task<IdpAnswer>> send, CancellationToken cancellationToken) =>
        CallAsync([scope], send, cancellationToken);

    private async Task<IdpAnswer> CallAsync(string[] scopes, Func<string, string, Task<IdpAnswer>> send, CancellationToken cancellationToken)
    {
        var url = _url.Value;
        var token = await tokens.GetServiceTokenAsync(scopes, url, false, cancellationToken).ConfigureAwait(false);
        var answer = await SendAsync(send, url, token).ConfigureAwait(false);
        if (answer.Status != 401)
        {
            return answer;
        }

        tokens.DropServiceToken(token);
        token = await tokens.GetServiceTokenAsync(scopes, url, true, cancellationToken).ConfigureAwait(false);
        return await SendAsync(send, url, token).ConfigureAwait(false);
    }

    async Task<DirectorySync?> INextIdpOrganizations.GetDirectoryAsync(string id, CancellationToken cancellationToken)
    {
        var answer = await ReadAsync(OrganizationScopes.Directory, At(id, "/scim"), cancellationToken).ConfigureAwait(false);
        if (answer is null)
        {
            return null;
        }

        var data = Record(answer.Data);
        var token = data.TryGetProperty("token", out var value) && value.ValueKind == JsonValueKind.Object ? value : (JsonElement?)null;
        return new DirectorySync
        {
            Url = Uri.TryCreate(Text(data, "url"), UriKind.Absolute, out var url) ? url : throw Unread(answer.Status),
            Token = token is { } info
                ? new DirectoryTokenInfo
                {
                    CreatedAt = Moment(info, "createdAt") ?? throw Unread(answer.Status),
                    ExpiresAt = Moment(info, "expiresAt") ?? throw Unread(answer.Status),
                    LastUsedAt = Moment(info, "lastUsedAt"),
                }
                : null,
        };
    }

    async Task<DirectoryToken> INextIdpOrganizations.CreateDirectoryTokenAsync(string id, string? actingUser, CancellationToken cancellationToken)
    {
        var answer = await ChangeAsync(OrganizationScopes.Directory, At(id, "/scim/token"), [], actingUser, cancellationToken).ConfigureAwait(false);
        var data = Record(answer.Data);
        return new DirectoryToken
        {
            Url = Uri.TryCreate(Text(data, "url"), UriKind.Absolute, out var url) ? url : throw Unread(answer.Status),
            Token = Text(data, "token"),
            ExpiresAt = Moment(data, "expiresAt") ?? throw Unread(answer.Status),
        };
    }

    async Task<bool> INextIdpOrganizations.RevokeDirectoryTokenAsync(string id, string? actingUser, CancellationToken cancellationToken)
    {
        var answer = await ChangeAsync(OrganizationScopes.Directory, At(id, "/scim/token/revoke"), [], actingUser, cancellationToken)
            .ConfigureAwait(false);
        return Flag(Record(answer.Data), "revoked");
    }

    async Task<DirectoryGroupPage> INextIdpOrganizations.ListGroupsAsync(string id, int? page, CancellationToken cancellationToken)
    {
        var suffix = page is { } number ? $"?page={number.ToString(CultureInfo.InvariantCulture)}" : string.Empty;
        var answer = await ReadAsync(OrganizationScopes.Accounts, At(id, $"/groups{suffix}"), cancellationToken).ConfigureAwait(false)
            ?? throw new NextIdpManagementException(ManagementRefusals.NotFound, "There's no such organization.", 404);
        var data = Record(answer.Data);
        return new DirectoryGroupPage
        {
            Groups = GroupsOf(data, answer.Status),
            Page = Number(data, "page"),
            PageCount = Number(data, "pageCount"),
            Total = Number(data, "total"),
        };
    }

    async Task<DirectoryGroupMembers?> INextIdpOrganizations.ListGroupMembersAsync(string id, string groupId, int? page, CancellationToken cancellationToken)
    {
        ArgumentException.ThrowIfNullOrEmpty(groupId);
        var suffix = page is { } number ? $"?page={number.ToString(CultureInfo.InvariantCulture)}" : string.Empty;
        var path = At(id, $"/groups/{Segment(groupId)}/members{suffix}");
        var answer = await ReadAsync(OrganizationScopes.Accounts, path, cancellationToken).ConfigureAwait(false);
        if (answer is null)
        {
            return null;
        }

        var data = Record(answer.Data);
        if (!data.TryGetProperty("accounts", out var list) || list.ValueKind != JsonValueKind.Array)
        {
            throw Unread(answer.Status);
        }

        return new DirectoryGroupMembers
        {
            Group = GroupOf(Field(answer, "group")),
            Accounts = [.. list.EnumerateArray().Select(UserOf)],
            Page = Number(data, "page"),
            PageCount = Number(data, "pageCount"),
            Total = Number(data, "total"),
        };
    }

    async Task<IReadOnlyList<DirectoryGroup>?> INextIdpOrganizations.ListAccountGroupsAsync(string id, string userId, CancellationToken cancellationToken)
    {
        ArgumentException.ThrowIfNullOrEmpty(userId);
        var path = At(id, $"/accounts/{Segment(userId)}/groups");
        var answer = await ReadAsync(OrganizationScopes.Accounts, path, cancellationToken).ConfigureAwait(false);
        return answer is null ? null : GroupsOf(Record(answer.Data), answer.Status);
    }

    private static List<DirectoryGroup> GroupsOf(JsonElement data, int status) =>
        data.TryGetProperty("groups", out var list) && list.ValueKind == JsonValueKind.Array
            ? [.. list.EnumerateArray().Select(GroupOf)]
            : throw Unread(status);

    private static DirectoryGroup GroupOf(JsonElement group) => new()
    {
        Id = Text(group, "id"),
        Name = Text(group, "name"),
        ExternalId = OptionalText(group, "externalId"),
        Members = Number(group, "members"),
        CreatedAt = Moment(group, "createdAt") ?? throw Unread(200),
        UpdatedAt = Moment(group, "updatedAt") ?? throw Unread(200),
    };

    private static async Task<IdpAnswer> SendAsync(Func<string, string, Task<IdpAnswer>> send, string url, string token)
    {
        try
        {
            return await send(url, token).ConfigureAwait(false);
        }
        catch (HttpRequestException)
        {
            // IdpHttp's errors hold the message only; this one names no URL or token either.
            throw new NextIdpException(NextIdpErrorCodes.ManagementUnavailable, "The management API didn't answer.");
        }
    }

    private static JsonObject Body(string userId)
    {
        ArgumentException.ThrowIfNullOrEmpty(userId);
        return new JsonObject { ["userId"] = userId };
    }

    /// <summary>As JavaScript's toISOString writes it, which the API reads.</summary>
    private static string Iso(DateTimeOffset value) =>
        value.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);

    private static NextIdpManagementException RefusalOf(IdpAnswer answer)
    {
        var code = answer.OAuthError() ?? $"http_{answer.Status.ToString(CultureInfo.InvariantCulture)}";
        var description = answer.String("error_description") ?? "No description.";
        return new NextIdpManagementException(code, $"The management API refused the call ({code}): {description}", answer.Status);
    }

    private static NextIdpException Unread(int status) => new(NextIdpErrorCodes.ManagementRefused, Unreadable, status);

    private static JsonElement Record(JsonElement? data) =>
        data is { ValueKind: JsonValueKind.Object } value ? value : throw Unread(200);

    private static JsonElement Field(IdpAnswer answer, string name) =>
        Record(answer.Data).TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Object
            ? value
            : throw Unread(answer.Status);

    private static ManagedUser UserOf(JsonElement user) => new()
    {
        Id = Text(user, "id"),
        Email = Text(user, "email"),
        Name = Text(user, "name"),
        EmailVerified = Flag(user, "emailVerified"),
        Status = Text(user, "status"),
        DisabledUntil = Moment(user, "disabledUntil"),
        TwoFactorEnabled = Flag(user, "twoFactorEnabled"),
        CreatedAt = Moment(user, "createdAt") ?? throw Unread(200),
        LastActiveAt = Moment(user, "lastActiveAt"),
    };

    private static Organization OrganizationOf(JsonElement organization)
    {
        if (!organization.TryGetProperty("domains", out var list) || list.ValueKind != JsonValueKind.Array)
        {
            throw Unread(200);
        }

        return new Organization
        {
            Id = Text(organization, "id"),
            Name = Text(organization, "name"),
            Domains = [.. list.EnumerateArray().Select(DomainOf)],
            RequireSso = organization.TryGetProperty("requireSso", out var requireSso) && requireSso.ValueKind == JsonValueKind.True,
            RequireTwoFactor = organization.TryGetProperty("requireTwoFactor", out var requireTwoFactor) && requireTwoFactor.ValueKind == JsonValueKind.True,
            CreatedAt = Moment(organization, "createdAt") ?? throw Unread(200),
        };
    }

    private static OrganizationDomain DomainOf(JsonElement domain)
    {
        var record = domain.TryGetProperty("record", out var value) && value.ValueKind == JsonValueKind.Object ? value : throw Unread(200);
        return new OrganizationDomain
        {
            Domain = Text(domain, "domain"),
            Verified = Flag(domain, "verified"),
            RecordName = Text(record, "name"),
            RecordValue = Text(record, "value"),
        };
    }

    private static ManagedRequest RequestOf(JsonElement request) => new()
    {
        Id = Text(request, "id"),
        Action = Text(request, "action"),
        UserId = Text(request, "userId"),
        Status = Text(request, "status"),
        Until = Moment(request, "until"),
        Note = OptionalText(request, "note"),
        Problem = OptionalText(request, "problem"),
        CreatedAt = Moment(request, "createdAt") ?? throw Unread(200),
        ExpiresAt = Moment(request, "expiresAt") ?? throw Unread(200),
        DecidedAt = Moment(request, "decidedAt"),
    };

    private static string Text(JsonElement record, string name) => OptionalText(record, name) ?? throw Unread(200);

    private static string? OptionalText(JsonElement record, string name) =>
        record.ValueKind == JsonValueKind.Object && record.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()
            : null;

    private static bool Flag(JsonElement record, string name) =>
        record.TryGetProperty(name, out var value) && value.ValueKind is JsonValueKind.True or JsonValueKind.False
            ? value.GetBoolean()
            : throw Unread(200);

    private static int Number(JsonElement record, string name) =>
        record.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var number)
            ? number
            : throw Unread(200);

    private static DateTimeOffset? Moment(JsonElement record, string name)
    {
        if (OptionalText(record, name) is not { } text)
        {
            return null;
        }

        return DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var moment)
            ? moment
            : throw Unread(200);
    }
}
