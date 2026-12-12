import { DEFAULT_APP_NAME } from "@/shared/config/app";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import en from "@/shared/i18n/dictionaries/en.json";
import { format } from "@/shared/i18n/format";
import type { ScopeItem } from "../types";

type ScopeStrings = Dictionary["consent"]["scopes"];

/**
 * What the server offers besides the OIDC scopes, its name (APP_NAME), and the words in the
 * page's language (English by default).
 */
export type ScopeWording = { apiScopes?: readonly string[]; appName?: string; t?: ScopeStrings };

/** The scopes this server offers (OIDC_SCOPES in auth-config) that have words of their own. */
const OIDC_SCOPES = ["openid", "profile", "email", "offline_access"] as const;

function isOidcScope(scope: string): scope is (typeof OIDC_SCOPES)[number] {
  return (OIDC_SCOPES as readonly string[]).includes(scope);
}

/**
 * The scopes of an authorization request, in words, in the order asked. `apiScopes` are the
 * APIs' scopes this server offers (OAUTH_API_SCOPES): named by their operator, so said the same
 * way for all. Unknown ones are left out: the authorize endpoint has already refused any this
 * server doesn't offer.
 */
export function consentScopes(
  scope: string | null | undefined,
  { apiScopes = [], appName = DEFAULT_APP_NAME, t = en.consent.scopes }: ScopeWording = {},
): ScopeItem[] {
  const asked = [...new Set((scope ?? "").split(" ").filter((value) => value !== ""))];
  return asked.flatMap((value) => {
    if (isOidcScope(value)) {
      const words = t[value];
      return [
        { scope: value, title: words.title, description: format(words.description, { appName }) },
      ];
    }
    if (!apiScopes.includes(value)) return [];
    return [
      {
        scope: value,
        title: format(t.api.title, { scope: value }),
        description: t.api.description,
      },
    ];
  });
}
