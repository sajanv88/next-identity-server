import "server-only";
import { parseEnv, type ServerEnv } from "./env-schema";

export type {
  EmailConfig,
  LegalLinks,
  OAuthApiConfig,
  ServerEnv,
  SocialConfig,
  TurnstileConfig,
} from "./env-schema";

let parsed: ServerEnv | undefined;

/**
 * The validated runtime configuration. Parsed on first use, not at import, so `next build`
 * never needs runtime secrets. Throws with every problem listed (names and rules only, never
 * values) when the environment is wrong.
 */
export function env(): ServerEnv {
  if (parsed) return parsed;
  const result = parseEnv(process.env);
  if (!result.ok) {
    throw new Error(`Invalid environment:\n  - ${result.errors.join("\n  - ")}`);
  }
  parsed = result.env;
  if (parsed.logoUrl && !parsed.emailLogoUrl) {
    console.warn(
      "LOGO_URL is an SVG, which Gmail and Outlook don't show, so the emails show the name alone. Set EMAIL_LOGO_URL to a PNG to put the logo in them.",
    );
  }
  return parsed;
}
