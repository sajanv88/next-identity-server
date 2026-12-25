using System.Text.RegularExpressions;

namespace NextIdp.AspNetCore.SignIn;

/// <summary>What a sign-in link may pass on, by the npm package's rules.</summary>
internal static partial class ReturnPath
{
    private const string Placeholder = "https://placeholder.invalid";

    private static readonly HashSet<string> Prompts = new(StringComparer.Ordinal) { "login", "consent", "select_account", "create" };

    /// <summary>A path of this app (<c>/orders?page=2</c>), or null: never another site, <c>//host</c> or a backslash.</summary>
    public static string? Safe(string? value)
    {
        if (value is null || !value.StartsWith('/') || value.StartsWith("//", StringComparison.Ordinal)
            || value.Contains('\\') || value.Any(char.IsControl))
        {
            return null;
        }

        if (!Uri.TryCreate(new Uri(Placeholder), value, out var url) || url.GetLeftPart(UriPartial.Authority) != Placeholder)
        {
            return null;
        }

        // Checked again once normalised: /.//host and /a/..//host become //host here.
        var path = url.PathAndQuery + url.Fragment;
        return path.StartsWith("//", StringComparison.Ordinal) ? null : path;
    }

    /// <summary><c>prompt</c> only when every value is <c>login</c>, <c>consent</c>, <c>select_account</c> or <c>create</c> (<c>none</c> is left out).</summary>
    public static string? Prompt(string? value)
    {
        var values = (value ?? string.Empty).Split(' ', StringSplitOptions.RemoveEmptyEntries);
        return values.Length > 0 && values.All(Prompts.Contains) ? string.Join(' ', values.Distinct(StringComparer.Ordinal)) : null;
    }

    /// <summary><c>login_hint</c>: trimmed, one line, no longer than an email address may be.</summary>
    public static string? LoginHint(string? value)
    {
        var hint = value?.Trim();
        return string.IsNullOrEmpty(hint) || hint.Length > 254 || hint.Any(char.IsControl) ? null : hint;
    }

    /// <summary><c>ui_locales</c>: up to 10 language tags shaped like <c>nl</c> or <c>nl-BE</c>; anything else and none at all.</summary>
    public static string? UiLocales(string? value)
    {
        var tags = (value ?? string.Empty).Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (tags.Length is 0 or > 10 || !tags.All(tag => tag.Length <= 35 && LanguageTag().IsMatch(tag)))
        {
            return null;
        }

        return string.Join(' ', tags.Distinct(StringComparer.Ordinal));
    }

    /// <summary><c>organization</c>: a UUID, lowercased, as Next-Identity Server keeps organizations; anything else and none.</summary>
    public static string? Organization(string? value) =>
        Guid.TryParseExact(value?.Trim(), "D", out var id) ? id.ToString("D") : null;

    [GeneratedRegex("^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$", RegexOptions.CultureInvariant)]
    private static partial Regex LanguageTag();
}
