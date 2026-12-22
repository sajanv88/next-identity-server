import { KeyIcon, MonitorIcon, ScanLineIcon, ShieldCheckIcon } from "@nuvui/icons";
import {
  NavigationMenu,
  NavigationMenuItem,
  NavigationMenuLink,
  NavigationMenuList,
} from "@nuvui/react";
import Link from "next/link";
import type { ReactNode } from "react";
import { SECURITY_PAGES, type SecurityPage } from "@/shared/auth/account-pages";
import { getI18n } from "@/shared/i18n/server";
import { signInMethodsForAccount } from "../../server/sign-in-methods";
import type { AccountUser } from "../../types";
import { ProfileHeader } from "../profile-header/profile-header";
import "./security-layout.scss";

const TABS: { page: SecurityPage; Icon: typeof KeyIcon }[] = [
  { page: "password", Icon: KeyIcon },
  { page: "twoFactor", Icon: ShieldCheckIcon },
  { page: "sessions", Icon: MonitorIcon },
  { page: "passkeys", Icon: ScanLineIcon },
];

/**
 * The profile pages: who's signed in, then the pages as vertical tabs beside the one that's
 * open. The tabs are links (each part is a page of its own, with its own address), so they're
 * a navigation menu with the open one marked, not a tab list.
 */
export async function SecurityLayout({
  user,
  active,
  children,
}: {
  user: AccountUser;
  active: SecurityPage;
  children: ReactNode;
}) {
  const [methods, { locale, t }] = await Promise.all([signInMethodsForAccount(active), getI18n()]);
  const signInWith = new Intl.ListFormat(locale, { type: "conjunction" }).format([
    ...(methods.hasPassword ? [t.profile.passwordMethod] : []),
    ...(methods.passkeys > 0 ? [t.profile.passkeyMethod] : []),
    ...methods.providers,
  ]);
  const tabs = TABS.filter(({ page }) => page !== "passkeys" || methods.passkeysOffered);
  return (
    <div className="security-layout">
      <ProfileHeader user={user} signInWith={signInWith} locale={locale} t={t.profile} />
      <div className="security-layout__body">
        <NavigationMenu
          aria-label={t.profile.settings}
          orientation="vertical"
          className="security-layout__nav"
        >
          <NavigationMenuList className="security-layout__tabs">
            {tabs.map(({ page, Icon }) => (
              <NavigationMenuItem key={page}>
                <NavigationMenuLink asChild active={page === active}>
                  <Link href={SECURITY_PAGES[page]} className="security-layout__tab">
                    <Icon size={16} aria-hidden="true" />
                    {t.profile.tabs[page]}
                  </Link>
                </NavigationMenuLink>
              </NavigationMenuItem>
            ))}
          </NavigationMenuList>
        </NavigationMenu>
        <div className="security-layout__content">{children}</div>
      </div>
    </div>
  );
}
