import type { LegalLinks } from "@/shared/config/env";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { rich } from "@/shared/i18n/rich";
import { ExternalTextLink } from "@/shared/ui/text-link/text-link";
import "./legal-notice.scss";

type LegalNoticeProps = LegalLinks & {
  /** What the person is doing, which begins the sentence: signing in or creating an account. */
  action: "signIn" | "signUp";
  /** The page's dictionary: its `legal` sentences and "(opens in a new tab)". */
  t: Pick<Dictionary, "legal" | "common">;
};

/**
 * The privacy policy and terms of service under a sign-in or sign-up form, in one sentence.
 * Only what's configured is named, and nothing at all when neither is.
 */
export function LegalNotice({ action, privacyPolicyUrl, termsOfServiceUrl, t }: LegalNoticeProps) {
  if (!termsOfServiceUrl && !privacyPolicyUrl) return null;
  const newTabNote = t.common.opensInNewTab;
  const terms = termsOfServiceUrl ? (
    <ExternalTextLink href={termsOfServiceUrl} newTabNote={newTabNote}>
      {t.legal.terms}
    </ExternalTextLink>
  ) : null;
  const privacy = privacyPolicyUrl ? (
    <ExternalTextLink href={privacyPolicyUrl} newTabNote={newTabNote}>
      {t.legal.privacy}
    </ExternalTextLink>
  ) : null;
  const sentence =
    terms && privacy
      ? t.legal[action].both
      : terms
        ? t.legal[action].termsOnly
        : t.legal.privacyOnly;
  return <p className="legal-notice">{rich(sentence, { terms, privacy })}</p>;
}
