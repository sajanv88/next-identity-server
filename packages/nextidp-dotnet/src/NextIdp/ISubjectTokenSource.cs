namespace NextIdp;

/// <summary>
/// The access token the current request was called with, to exchange for one meant for the next API.
/// <c>NextIdp.AspNetCore</c> registers one that reads it from the request; register your own to use
/// exchanged tokens elsewhere.
/// </summary>
public interface ISubjectTokenSource
{
    /// <summary>The current access token, or null outside a request that has one.</summary>
    string? Current { get; }
}
