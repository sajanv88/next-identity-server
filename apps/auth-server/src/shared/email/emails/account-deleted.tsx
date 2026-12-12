import { format } from "@/shared/i18n/format";
import {
  type Brand,
  EmailLayout,
  EmailNote,
  EmailText,
  type EmailWords,
  ENGLISH_EMAIL_WORDS,
} from "../components/email-layout";

export type AccountDeletedProps = Brand & { words?: EmailWords | undefined };

/** To someone whose account an admin deleted: the last email this server sends them. */
export default function AccountDeleted({
  appName,
  logoUrl,
  locale = "en",
  words = ENGLISH_EMAIL_WORDS,
}: AccountDeletedProps) {
  const t = words.accountDeleted;
  return (
    <EmailLayout
      appName={appName}
      logoUrl={logoUrl}
      locale={locale}
      words={words}
      preview={format(t.preview, { appName })}
      heading={t.subject}
    >
      <EmailText>{format(t.text, { appName })}</EmailText>
      <EmailNote>{t.note}</EmailNote>
    </EmailLayout>
  );
}

AccountDeleted.PreviewProps = { appName: "Next-Identity Server" } satisfies AccountDeletedProps;
