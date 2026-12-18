using Microsoft.AspNetCore.Mvc.RazorPages;
using NextIdp.AspNetCore;
using NextIdp.AspNetCore.SignIn;

namespace ExampleDotnet.Pages;

public sealed class IndexModel : PageModel
{
    public NextIdpSession? Session { get; private set; }

    public string? Problem { get; private set; }

    public async Task OnGetAsync(string? error)
    {
        Session = await HttpContext.GetNextIdpSessionAsync();
        if (error is not null && NextIdpSignInErrors.IsSignInErrorCode(error))
        {
            Problem = error == NextIdpSignInErrors.AccessDenied
                ? "You chose not to sign in."
                : "Signing in didn't work. Try again.";
        }
    }
}
