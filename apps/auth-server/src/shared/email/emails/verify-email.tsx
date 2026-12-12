import { format } from "@/shared/i18n/format";
import {
  type Brand,
  EmailAction,
  EmailLayout,
  EmailNote,
  EmailText,
  type EmailWords,
  ENGLISH_EMAIL_WORDS,
  minutes,
} from "../components/email-layout";

export type VerifyEmailProps = Brand & {
  url: string;
  expiresInMinutes: number;
  words?: EmailWords | undefined;
};

export default function VerifyEmail({
  appName,
  logoUrl,
  locale = "en",
  words = ENGLISH_EMAIL_WORDS,
  url,
  expiresInMinutes,
}: VerifyEmailProps) {
  const t = words.verifyEmail;
  const text = format(t.text, { appName });
  return (
    <EmailLayout
      appName={appName}
      logoUrl={logoUrl}
      locale={locale}
      words={words}
      fallbackUrl={url}
      preview={text}
      heading={t.subject}
    >
      <EmailText>{text}</EmailText>
      <EmailAction href={url}>{t.action}</EmailAction>
      <EmailNote>
        {format(t.note, { minutes: minutes(expiresInMinutes, locale, words) })}{" "}
        {words.layout.ignoreIfNotYou}
      </EmailNote>
    </EmailLayout>
  );
}

VerifyEmail.PreviewProps = {
  appName: "Next-Identity Server",
  url: "http://auth.localtest.me:3000/api/auth/verify-email?token=preview&callbackURL=%2F",
  expiresInMinutes: 60,
} satisfies VerifyEmailProps;
