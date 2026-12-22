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

export type PasskeyAddedProps = Brand & {
  name?: string | undefined;
  settingsUrl: string;
  words?: EmailWords | undefined;
};

/** To someone whose account got a passkey: how they notice one they didn't add. */
export default function PasskeyAdded({
  appName,
  logoUrl,
  locale = "en",
  words = ENGLISH_EMAIL_WORDS,
  name,
  settingsUrl,
}: PasskeyAddedProps) {
  const t = words.passkeyAdded;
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
      <EmailText>
        {name ? format(t.textNamed, { appName, name }) : format(t.text, { appName })}
      </EmailText>
      <EmailAction href={settingsUrl}>{t.action}</EmailAction>
      <EmailNote>{t.note}</EmailNote>
    </EmailLayout>
  );
}

PasskeyAdded.PreviewProps = {
  appName: "Next-Identity Server",
  name: "MacBook",
  settingsUrl: "http://auth.localtest.me:3000/account/security/passkeys",
} satisfies PasskeyAddedProps;
