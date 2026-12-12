import { countPendingManagementRequests, db } from "@repo/db";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import { ADMIN_PAGES } from "@/features/admin-area";
import { managementApiEnabled } from "@/features/user-admin";
import { AppearanceMenu } from "@/shared/appearance/appearance-menu";
import { requireSession } from "@/shared/auth/session";
import { SignOutButton } from "@/shared/auth/sign-out-button";
import { LanguageMenu } from "@/shared/i18n/language-menu";
import { getI18n, languageChoices } from "@/shared/i18n/server";
import { PageShell, type ShellLink } from "@/shared/ui/page-shell/page-shell";

// Reads the session on the server before rendering anything, by design: protected UI never
// streams ahead of the auth check. So navigations here block (Next's guide for authentication
// with Cache Components); instant-navigation validation is off for this segment.
export const instant = false;

// The session check here sends anonymous visitors to the login page; each page and server
// action still checks for itself, because a layout isn't re-run on every navigation.
export default async function SignedInLayout({ children }: { children: ReactNode }) {
  const returnTo = (await headers()).get("x-pathname") ?? "/";
  const session = await requireSession(returnTo);
  const isAdmin = session.user.role === "admin";
  const [{ t }, languages] = await Promise.all([getI18n(), languageChoices()]);
  // One link to the admin area, with how many requests wait there (as of this render).
  const waiting = isAdmin && managementApiEnabled() ? await countPendingManagementRequests(db) : 0;
  const links: ShellLink[] = [
    { href: "/account/security", label: t.shell.myProfile },
    ...(isAdmin
      ? [
          {
            href: ADMIN_PAGES.overview,
            label: t.shell.admin,
            waiting,
            waitingLabel: t.shell.waiting,
          } satisfies ShellLink,
        ]
      : []),
  ];

  return (
    <PageShell
      links={links}
      actions={
        <>
          <LanguageMenu choices={languages} />
          <AppearanceMenu />
          <SignOutButton labels={t.shell} />
        </>
      }
    >
      {children}
    </PageShell>
  );
}
