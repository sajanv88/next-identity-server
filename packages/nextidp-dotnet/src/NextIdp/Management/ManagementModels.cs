namespace NextIdp.Management;

/// <summary>The scopes the management API checks: looking up, and asking for changes.</summary>
public static class ManagementScopes
{
    /// <summary>Looking accounts up.</summary>
    public const string Read = "management:users.read";

    /// <summary>Asking for sign-outs, disables and enables, and reading those requests back.</summary>
    public const string Manage = "management:users.manage";
}

/// <summary>
/// The organization API's scopes (ORGANIZATION_API=true on the server), for the client an admin chose
/// as the platform: changing organizations and their domains, and acting on their managed accounts.
/// </summary>
public static class OrganizationScopes
{
    /// <summary>Creating, reading, renaming and deleting organizations, and setting and checking their domains.</summary>
    public const string Manage = "organizations:manage";

    /// <summary>Listing, looking up, signing out, disabling, enabling and resetting the accounts an organization manages, and reading its directory groups.</summary>
    public const string Accounts = "organizations:accounts";

    /// <summary>An organization's directory sync token (SCIM=true on the auth server).</summary>
    public const string Directory = "organizations:directory";
}

/// <summary>The values of <see cref="ManagedUser.Status"/>.</summary>
public static class ManagedUserStatus
{
    /// <summary>Can sign in.</summary>
    public const string Active = "active";

    /// <summary>Disabled, until <see cref="ManagedUser.DisabledUntil"/> or until enabled.</summary>
    public const string Disabled = "disabled";

    /// <summary>Hasn't confirmed their email yet.</summary>
    public const string Unconfirmed = "unconfirmed";
}

/// <summary>The values of <see cref="ManagedRequest.Action"/>.</summary>
public static class ManagedRequestAction
{
    /// <summary>Sign the account out everywhere.</summary>
    public const string SignOut = "user.sign_out";

    /// <summary>Disable the account.</summary>
    public const string Disable = "user.disable";

    /// <summary>Enable a disabled account.</summary>
    public const string Enable = "user.enable";
}

/// <summary>The values of <see cref="ManagedRequest.Status"/>.</summary>
public static class ManagedRequestStatus
{
    /// <summary>Waiting for an admin.</summary>
    public const string Pending = "pending";

    /// <summary>An admin approved it, and it's done.</summary>
    public const string Approved = "approved";

    /// <summary>An admin denied it, with a <see cref="ManagedRequest.Note"/> if they wrote one.</summary>
    public const string Denied = "denied";

    /// <summary>Seven days passed without a decision.</summary>
    public const string Expired = "expired";

    /// <summary>Approved, but something had changed, so it couldn't be done: <see cref="ManagedRequest.Problem"/> says what.</summary>
    public const string Failed = "failed";
}

/// <summary>The codes in <see cref="NextIdpManagementException.Refusal"/> the management API answers with.</summary>
public static class ManagementRefusals
{
    /// <summary>The token was refused (401): a client that's disabled, or not linked to the API.</summary>
    public const string InvalidToken = "invalid_token";

    /// <summary>The client lacks the scope the call needs (403).</summary>
    public const string InsufficientScope = "insufficient_scope";

    /// <summary>An admin's account: only another admin manages it, on the admin pages (403).</summary>
    public const string AdminAccount = "admin_account";

    /// <summary>There's no such account (404).</summary>
    public const string NotFound = "not_found";

    /// <summary>An enable for an account that isn't disabled (409).</summary>
    public const string NotDisabled = "not_disabled";

    /// <summary>An enable for an account an admin disabled on the admin pages (409).</summary>
    public const string DisabledByAdmin = "disabled_by_admin";

    /// <summary>This service already has 100 requests waiting (429).</summary>
    public const string TooManyPending = "too_many_pending";

    /// <summary>Something in the call was wrong (400): the message says what.</summary>
    public const string InvalidRequest = "invalid_request";

    /// <summary>The organization API, from a client that isn't the platform's, or before an admin chose one (403).</summary>
    public const string NotThePlatform = "not_the_platform";

    /// <summary>An organization with this id exists already (409).</summary>
    public const string Exists = "exists";

    /// <summary>Another organization claims one of these domains (409).</summary>
    public const string DomainTaken = "domain_taken";

    /// <summary>An enable for an account this organization didn't disable (409).</summary>
    public const string DisabledElsewhere = "disabled_elsewhere";
}

/// <summary>An account as the management API shows it: no secrets, and no reason an admin wrote.</summary>
public sealed record ManagedUser
{
    /// <summary>The account's id, the <c>sub</c> of its tokens.</summary>
    public required string Id { get; init; }

    /// <summary>Its email address.</summary>
    public required string Email { get; init; }

    /// <summary>Its name.</summary>
    public required string Name { get; init; }

    /// <summary>Whether the email is confirmed.</summary>
    public required bool EmailVerified { get; init; }

    /// <summary>One of <see cref="ManagedUserStatus"/>.</summary>
    public required string Status { get; init; }

    /// <summary>When a disabled account opens again; null when it's until enabled, or not disabled.</summary>
    public DateTimeOffset? DisabledUntil { get; init; }

    /// <summary>Whether two-factor is on.</summary>
    public required bool TwoFactorEnabled { get; init; }

    /// <summary>When the account was made.</summary>
    public required DateTimeOffset CreatedAt { get; init; }

    /// <summary>When one of its sessions was last used; null when none is left.</summary>
    public DateTimeOffset? LastActiveAt { get; init; }
}

/// <summary>A request this service filed, as the API shows it.</summary>
public sealed record ManagedRequest
{
    /// <summary>The request's id, to check back on it.</summary>
    public required string Id { get; init; }

    /// <summary>One of <see cref="ManagedRequestAction"/>.</summary>
    public required string Action { get; init; }

    /// <summary>The account it's about.</summary>
    public required string UserId { get; init; }

    /// <summary>One of <see cref="ManagedRequestStatus"/>.</summary>
    public required string Status { get; init; }

    /// <summary>For a disable: when the account opens again; null is until enabled.</summary>
    public DateTimeOffset? Until { get; init; }

    /// <summary>What the deciding admin wrote, if anything.</summary>
    public string? Note { get; init; }

    /// <summary>Why an approved request couldn't be done, when it failed.</summary>
    public string? Problem { get; init; }

    /// <summary>When it was filed.</summary>
    public required DateTimeOffset CreatedAt { get; init; }

    /// <summary>When it expires without a decision.</summary>
    public required DateTimeOffset ExpiresAt { get; init; }

    /// <summary>When an admin decided; null while it's pending, and for an expired one.</summary>
    public DateTimeOffset? DecidedAt { get; init; }
}

/// <summary>One page of this service's requests, newest first.</summary>
public sealed record ManagedRequestPage
{
    /// <summary>The requests on this page.</summary>
    public required IReadOnlyList<ManagedRequest> Requests { get; init; }

    /// <summary>This page's number, from 1.</summary>
    public required int Page { get; init; }

    /// <summary>How many pages there are.</summary>
    public required int PageCount { get; init; }

    /// <summary>How many requests match, on every page.</summary>
    public required int Total { get; init; }
}

/// <summary>Which of this service's requests to list.</summary>
public sealed record ManagedRequestFilter
{
    /// <summary>Only those in this status, one of <see cref="ManagedRequestStatus"/>.</summary>
    public string? Status { get; init; }

    /// <summary>Only requests about this account.</summary>
    public string? UserId { get; init; }

    /// <summary>Only requests decided or expired since then: what changed since the last check.</summary>
    public DateTimeOffset? Since { get; init; }

    /// <summary>From 1; 50 requests a page.</summary>
    public int? Page { get; init; }
}

/// <summary>One of an organization's email domains, and the DNS TXT record that proves it.</summary>
public sealed record OrganizationDomain
{
    /// <summary>The domain, lowercased.</summary>
    public required string Domain { get; init; }

    /// <summary>Whether its record was found.</summary>
    public required bool Verified { get; init; }

    /// <summary>The host to publish the TXT record at.</summary>
    public required string RecordName { get; init; }

    /// <summary>The record's text.</summary>
    public required string RecordValue { get; init; }
}

/// <summary>An organization as the organization API shows it, under the platform's own id.</summary>
public sealed record Organization
{
    /// <summary>The platform's id for it.</summary>
    public required string Id { get; init; }

    /// <summary>Its name, shown on the sign-in page.</summary>
    public required string Name { get; init; }

    /// <summary>The email domains it claims.</summary>
    public required IReadOnlyList<OrganizationDomain> Domains { get; init; }

    /// <summary>Its managed accounts must sign in through its company sign-in, once that's on.</summary>
    public bool RequireSso { get; init; }

    /// <summary>Its managed accounts must have two-factor, unless they sign in through its company sign-in.</summary>
    public bool RequireTwoFactor { get; init; }

    /// <summary>When it was created.</summary>
    public required DateTimeOffset CreatedAt { get; init; }
}

/// <summary>What <see cref="INextIdpOrganizations.UpdateSettingsAsync"/> changes; anything left null stays.</summary>
public sealed record OrganizationSettings
{
    /// <summary>Whether its managed accounts must sign in through its company sign-in.</summary>
    public bool? RequireSso { get; init; }

    /// <summary>Whether its managed accounts must have two-factor, unless they sign in through its company sign-in.</summary>
    public bool? RequireTwoFactor { get; init; }
}

/// <summary>A single-use link for the organization's own admin to set up its company sign-in.</summary>
public sealed record SetupLink
{
    /// <summary>The link. Send it to the organization's admin only.</summary>
    public required Uri Url { get; init; }

    /// <summary>When it stops working: 24 hours after it was made.</summary>
    public required DateTimeOffset ExpiresAt { get; init; }
}

/// <summary>An organization to create.</summary>
public sealed record NewOrganization
{
    /// <summary>The platform's own id for it, a UUID: the auth server keeps it as the organization's id.</summary>
    public required string Id { get; init; }

    /// <summary>Its name.</summary>
    public required string Name { get; init; }

    /// <summary>Email domains it claims, each to be proven with its DNS record. At most ten, no free mail.</summary>
    public IReadOnlyList<string>? Domains { get; init; }
}

/// <summary>What checking an organization's DNS records found.</summary>
public sealed record DomainCheck
{
    /// <summary>The organization, with each domain as it stands now.</summary>
    public required Organization Organization { get; init; }

    /// <summary>The domains whose record wasn't there (yet).</summary>
    public required IReadOnlyList<string> Missing { get; init; }
}

/// <summary>One page of the accounts an organization manages, by email, 50 a page.</summary>
public sealed record OrganizationAccountPage
{
    /// <summary>The accounts on this page.</summary>
    public required IReadOnlyList<ManagedUser> Accounts { get; init; }

    /// <summary>This page's number, from 1.</summary>
    public required int Page { get; init; }

    /// <summary>How many pages there are.</summary>
    public required int PageCount { get; init; }

    /// <summary>How many accounts it manages.</summary>
    public required int Total { get; init; }
}

/// <summary>The directory sync token in force, never the token itself.</summary>
public sealed record DirectoryTokenInfo
{
    /// <summary>When it was made.</summary>
    public required DateTimeOffset CreatedAt { get; init; }

    /// <summary>When it stops working.</summary>
    public required DateTimeOffset ExpiresAt { get; init; }

    /// <summary>When the identity provider last used it; null when it hasn't.</summary>
    public DateTimeOffset? LastUsedAt { get; init; }
}

/// <summary>An organization's directory sync: where its identity provider sends, and the token in force.</summary>
public sealed record DirectorySync
{
    /// <summary>The SCIM base URL to give the identity provider (Okta, Entra ID).</summary>
    public required Uri Url { get; init; }

    /// <summary>The token in force; null when there's none.</summary>
    public DirectoryTokenInfo? Token { get; init; }
}

/// <summary>A new directory sync token, shown once: give it to the identity provider.</summary>
public sealed record DirectoryToken
{
    /// <summary>The SCIM base URL to give the identity provider.</summary>
    public required Uri Url { get; init; }

    /// <summary>The token. Never in <see cref="ToString"/>, so a log line can't show it.</summary>
    public required string Token { get; init; }

    /// <summary>When it stops working.</summary>
    public required DateTimeOffset ExpiresAt { get; init; }

    private bool PrintMembers(System.Text.StringBuilder builder)
    {
        builder.Append("Url = ").Append(Url).Append(", Token = [hidden], ExpiresAt = ").Append(ExpiresAt.ToString("O", System.Globalization.CultureInfo.InvariantCulture));
        return true;
    }
}

/// <summary>A group an organization's directory pushed over SCIM, to map to the platform's own roles.</summary>
public sealed record DirectoryGroup
{
    /// <summary>Its id on the auth server.</summary>
    public required string Id { get; init; }

    /// <summary>Its name, as the directory sent it.</summary>
    public required string Name { get; init; }

    /// <summary>The identity provider's own id for it, when it sent one.</summary>
    public string? ExternalId { get; init; }

    /// <summary>How many members the directory pushed; the members listed are the managed ones only.</summary>
    public required int Members { get; init; }

    /// <summary>When the directory pushed it.</summary>
    public required DateTimeOffset CreatedAt { get; init; }

    /// <summary>When the directory last changed it.</summary>
    public required DateTimeOffset UpdatedAt { get; init; }
}

/// <summary>One page of an organization's directory groups, by name, 50 a page.</summary>
public sealed record DirectoryGroupPage
{
    /// <summary>The groups on this page.</summary>
    public required IReadOnlyList<DirectoryGroup> Groups { get; init; }

    /// <summary>This page's number, from 1.</summary>
    public required int Page { get; init; }

    /// <summary>How many pages there are.</summary>
    public required int PageCount { get; init; }

    /// <summary>How many groups there are.</summary>
    public required int Total { get; init; }
}

/// <summary>A directory group and one page of its members, as the account list shows accounts.</summary>
public sealed record DirectoryGroupMembers
{
    /// <summary>The group.</summary>
    public required DirectoryGroup Group { get; init; }

    /// <summary>Its managed members on this page.</summary>
    public required IReadOnlyList<ManagedUser> Accounts { get; init; }

    /// <summary>This page's number, from 1.</summary>
    public required int Page { get; init; }

    /// <summary>How many pages there are.</summary>
    public required int PageCount { get; init; }

    /// <summary>How many managed members it has.</summary>
    public required int Total { get; init; }
}
