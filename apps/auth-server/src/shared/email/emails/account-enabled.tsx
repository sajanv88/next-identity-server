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

export type AccountEnabledProps = Brand & { loginUrl: string; words?: EmailWords | undefined };

/** To someone whose disabled account an admin enabled. */
export default function AccountEnabled({
  appName,
  logoUrl,
  locale = "en",
  words = ENGLISH_EMAIL_WORDS,
  loginUrl,
}: AccountEnabledProps) {
  const t = words.accountEnabled;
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
      <EmailNote>{words.layout.askAdmin}</EmailNote>
    </EmailLayout>
  );
}

AccountEnabled.PreviewProps = {
  appName: "Next-Identity Server",
  loginUrl: "http://auth.localtest.me:3000/login",
} satisfies AccountEnabledProps;
