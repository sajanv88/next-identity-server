import { format } from "@/shared/i18n/format";
import {
  type Brand,
  EmailAction,
  EmailLayout,
  EmailNote,
  EmailText,
  type EmailWords,
  ENGLISH_EMAIL_WORDS,
} from "../components/email-layout";

export type TwoFactorResetProps = Brand & {
  /** Where two-factor is set up again. */
  settingsUrl: string;
  /** Whether it's required of them, so they set it up again at their next sign-in. */
  required: boolean;
  /** Their passkeys went too. */
  passkeysRemoved?: boolean | undefined;
  words?: EmailWords | undefined;
};

/**
 * To someone whose two-factor an admin reset, usually because they lost their phone. If they
 * didn't ask for it, it's the email that tells them something is wrong.
 */
export default function TwoFactorReset({
  appName,
  logoUrl,
  locale = "en",
  words = ENGLISH_EMAIL_WORDS,
  settingsUrl,
  required,
  passkeysRemoved = false,
}: TwoFactorResetProps) {
  const t = words.twoFactorReset;
  return (
    <EmailLayout
      appName={appName}
      logoUrl={logoUrl}
      locale={locale}
      words={words}
      fallbackUrl={settingsUrl}
      preview={format(t.preview, { appName })}
      heading={t.subject}
    >
      <EmailText>{format(t.text, { appName })}</EmailText>
      <EmailText>{t.signedOut}</EmailText>
      {passkeysRemoved ? <EmailText>{t.passkeysRemoved}</EmailText> : null}
      <EmailText>{required ? t.required : t.optional}</EmailText>
      <EmailAction href={settingsUrl}>{t.action}</EmailAction>
      <EmailNote>{t.note}</EmailNote>
    </EmailLayout>
  );
}

TwoFactorReset.PreviewProps = {
  appName: "Next-Identity Server",
  settingsUrl: "http://auth.localtest.me:3000/account/security/two-factor",
  required: true,
} satisfies TwoFactorResetProps;
