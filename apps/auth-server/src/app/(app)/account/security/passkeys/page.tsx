import type { Metadata } from "next";
import { SecurityPasskeysScreen } from "@/features/account-security";
import { PasskeySettings, passkeyRows } from "@/features/passkey-settings";
import { SECURITY_PAGES } from "@/shared/auth/account-pages";
import { requireSession } from "@/shared/auth/session";
import { getI18n } from "@/shared/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.profile.passkeysPageTitle };
}

// Blocks on the session check by design (see the (app) layout).
export const instant = false;

export default async function AccountPasskeysPage() {
  const session = await requireSession(SECURITY_PAGES.passkeys);
  return (
    <SecurityPasskeysScreen
      user={session.user}
      passkeys={<PasskeySettings passkeys={await passkeyRows(session.user.id)} />}
    />
  );
}
