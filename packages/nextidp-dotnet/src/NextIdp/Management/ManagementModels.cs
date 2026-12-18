namespace NextIdp.Management;

/// <summary>The scopes the management API checks: looking up, and asking for changes.</summary>
public static class ManagementScopes
{
    /// <summary>Looking accounts up.</summary>
    public const string Read = "management:users.read";

    /// <summary>Asking for sign-outs, disables and enables, and reading those requests back.</summary>
    public const string Manage = "management:users.manage";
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
