import { format } from "@/shared/i18n/format";
import {
  type Brand,
  EmailLayout,
  EmailNote,
  EmailText,
  type EmailWords,
  ENGLISH_EMAIL_WORDS,
} from "../components/email-layout";

export type AccountDisabledProps = Brand & {
  /** When it opens again by itself, as the email says it ("1 December 2026"), or none. */
  until?: string | undefined;
  /** The company's directory turned it off, not an admin. */
  byDirectory?: boolean | undefined;
  words?: EmailWords | undefined;
};

/** To someone whose account an admin, or their company's directory, disabled. Never the admin's reason. */
export default function AccountDisabled({
  appName,
  logoUrl,
  locale = "en",
  words = ENGLISH_EMAIL_WORDS,
  until,
  byDirectory = false,
}: AccountDisabledProps) {
  const t = words.accountDisabled;
  return (
    <EmailLayout
      appName={appName}
      logoUrl={logoUrl}
      locale={locale}
      words={words}
      preview={format(byDirectory ? t.directoryPreview : t.preview, { appName })}
      heading={t.subject}
    >
      <EmailText>{format(byDirectory ? t.directoryText : t.text, { appName })}</EmailText>
      <EmailText>
        {byDirectory ? t.directoryUntil : until ? format(t.until, { until }) : t.untilEnabled}
      </EmailText>
      <EmailNote>{words.layout.askAdmin}</EmailNote>
    </EmailLayout>
  );
}

AccountDisabled.PreviewProps = {
  appName: "Next-Identity Server",
  until: "1 December 2026",
} satisfies AccountDisabledProps;
