import { Navbar, NavbarActions, NavbarBrand, NavbarMenu, NavbarNav } from "@nuvui/react";
import Link from "next/link";
import type { ReactNode } from "react";
import { env } from "@/shared/config/env";
import { getI18n } from "@/shared/i18n/server";
import { BrandMark } from "@/shared/ui/brand-mark/brand-mark";
import { PageShellLinks, type ShellLink } from "./page-shell-links";
import "./page-shell.scss";

export type { ShellLink } from "./page-shell-links";

type PageShellProps = {
  /** The signed-in user's places: account security, and client admin for admins. */
  links: ShellLink[];
  /** At the far end of the bar at every width, such as a sign-out button. */
  actions?: ReactNode;
  /** The page, starting with its PageHeader. */
  children: ReactNode;
};

/**
 * Rendered by the signed-in layout so it stays put while pages change. Each page renders its
 * own heading with PageHeader. A server component; only the links' `current` state runs on the
 * client.
 */
export async function PageShell({ links, actions, children }: PageShellProps) {
  const { appName, logoUrl } = env();
  const { t } = await getI18n();
  return (
    <div className="page-shell">
      <a className="page-shell__skip" href="#content">
        {t.common.skipToContent}
      </a>
      <Navbar sticky>
        <NavbarBrand>
          <Link className="page-shell__brand" href="/">
            <BrandMark logoUrl={logoUrl} size={20} logoSize={28} />
            {appName}
          </Link>
        </NavbarBrand>
        <NavbarNav aria-label={t.common.mainNavigation}>
          <PageShellLinks links={links} />
        </NavbarNav>
        <NavbarActions>
          {actions}
          <NavbarMenu label={t.common.menu} closeLabel={t.common.close}>
            <nav aria-label={t.common.mainNavigation}>
              <PageShellLinks links={links} />
            </nav>
          </NavbarMenu>
        </NavbarActions>
      </Navbar>
      <main className="page-shell__main" id="content">
        {children}
      </main>
    </div>
  );
}
