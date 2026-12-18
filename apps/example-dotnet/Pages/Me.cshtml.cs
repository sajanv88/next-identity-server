using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;
using NextIdp.AspNetCore;

namespace ExampleDotnet.Pages;

[Authorize]
public sealed class MeModel : PageModel
{
    public NextIdpSession Session { get; private set; } = null!;

    public async Task<IActionResult> OnGetAsync()
    {
        if (await HttpContext.GetNextIdpSessionAsync() is not { } session)
        {
            return Challenge();
        }

        Session = session;
        return Page();
    }
}
