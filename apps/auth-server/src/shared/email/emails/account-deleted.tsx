import { format } from "@/shared/i18n/format";
import {
  type Brand,
  EmailLayout,
  EmailNote,
  EmailText,
  type EmailWords,
  ENGLISH_EMAIL_WORDS,
} from "../components/email-layout";

export type AccountDeletedProps = Brand & {
  /** They deleted it themselves, on My profile. */
  bySelf?: boolean | undefined;
  words?: EmailWords | undefined;
};

/** To someone whose account was deleted, by an admin or by them: the last email they get. */
export default function AccountDeleted({
  appName,
  logoUrl,
  locale = "en",
  bySelf = false,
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
      <EmailText>{format(bySelf ? t.textBySelf : t.text, { appName })}</EmailText>
      <EmailNote>{bySelf ? t.noteBySelf : t.note}</EmailNote>
    </EmailLayout>
  );
}

AccountDeleted.PreviewProps = { appName: "Next-Identity Server" } satisfies AccountDeletedProps;
