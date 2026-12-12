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

export type ExistingAccountProps = Brand & {
  loginUrl: string;
  resetUrl: string;
  words?: EmailWords | undefined;
};

/** To the owner of an address someone tried to sign up with again. */
export default function ExistingAccount({
  appName,
  logoUrl,
  locale = "en",
  words = ENGLISH_EMAIL_WORDS,
  loginUrl,
  resetUrl,
}: ExistingAccountProps) {
  const t = words.existingAccount;
  return (
    <EmailLayout
      appName={appName}
      logoUrl={logoUrl}
      locale={locale}
      words={words}
      fallbackUrl={loginUrl}
      preview={format(t.preview, { appName })}
      heading={t.subject}
    >
      <EmailText>{format(t.text, { appName })}</EmailText>
      <EmailAction href={loginUrl}>{t.action}</EmailAction>
      {/* On its own line, so nothing sticks to the address in the plain-text part. */}
      <EmailNote>
        {t.forgotPassword}
        <br />
        {resetUrl}
      </EmailNote>
      <EmailNote>{words.layout.ignoreIfNotYou}</EmailNote>
    </EmailLayout>
  );
}

ExistingAccount.PreviewProps = {
  appName: "Next-Identity Server",
  loginUrl: "http://auth.localtest.me:3000/login",
  resetUrl: "http://auth.localtest.me:3000/forgot-password",
} satisfies ExistingAccountProps;
