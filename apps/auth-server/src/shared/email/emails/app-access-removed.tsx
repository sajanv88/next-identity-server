import { format } from "@/shared/i18n/format";
import {
  type Brand,
  EmailLayout,
  EmailNote,
  EmailText,
  type EmailWords,
  ENGLISH_EMAIL_WORDS,
} from "../components/email-layout";

export type AppAccessRemovedProps = Brand & { app: string; words?: EmailWords | undefined };

/** To someone whose access to one app an admin removed. */
export default function AppAccessRemoved({
  appName,
  logoUrl,
  locale = "en",
  words = ENGLISH_EMAIL_WORDS,
  app,
}: AppAccessRemovedProps) {
  const t = words.appAccessRemoved;
  return (
    <EmailLayout
      appName={appName}
      logoUrl={logoUrl}
      locale={locale}
      words={words}
      preview={format(t.preview, { app, appName })}
      heading={t.subject}
    >
      <EmailText>{format(t.text, { app, appName })}</EmailText>
      <EmailNote>{words.layout.askAdmin}</EmailNote>
    </EmailLayout>
  );
}

AppAccessRemoved.PreviewProps = {
  appName: "Next-Identity Server",
  app: "Claude Code",
} satisfies AppAccessRemovedProps;
