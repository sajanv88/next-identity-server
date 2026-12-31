"use client";

import {
  ActivityIcon,
  BriefcaseIcon,
  BuildingIcon,
  GlobeIcon,
  GridIcon,
  InboxIcon,
  LanguagesIcon,
  LayoutDashboardIcon,
  SendIcon,
  UsersIcon,
} from "@nuvui/icons";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMain,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
  VisuallyHidden,
} from "@nuvui/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect } from "react";
import { ADMIN_PAGES, ADMIN_SIDEBAR_COOKIE, type AdminPage } from "../../paths";
import "./admin-shell.scss";

type Item = { page: AdminPage; label: string; Icon: typeof UsersIcon };

const GROUPS: { label: string; items: Item[] }[] = [
  {
    label: "People",
    items: [
      { page: "users", label: "Users", Icon: UsersIcon },
      { page: "organizations", label: "Organizations", Icon: BriefcaseIcon },
      { page: "requests", label: "Requests", Icon: InboxIcon },
      { page: "activity", label: "Activity", Icon: ActivityIcon },
    ],
  },
  {
    label: "Apps",
    items: [
      { page: "clients", label: "OIDC clients", Icon: GridIcon },
      { page: "origins", label: "Trusted origins", Icon: GlobeIcon },
      { page: "webhooks", label: "Webhooks", Icon: SendIcon },
    ],
  },
  {
    label: "Sign-in",
    items: [
      { page: "sso", label: "Single sign-on", Icon: BuildingIcon },
      { page: "languages", label: "Languages", Icon: LanguagesIcon },
    ],
  },
];

/** The page that's open: the overview only at /admin itself, any other by its prefix. */
function isOpen(page: AdminPage, pathname: string): boolean {
  const href = ADMIN_PAGES[page];
  if (page === "overview") return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

function NavItem({ page, label, Icon, waiting }: Item & { waiting?: number | undefined }) {
  const pathname = usePathname();
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild active={isOpen(page, pathname)} tooltip={label}>
        <Link href={ADMIN_PAGES[page]}>
          <Icon aria-hidden="true" />
          <span>{label}</span>
          {waiting ? (
            <SidebarMenuBadge>
              {waiting}
              <VisuallyHidden> waiting</VisuallyHidden>
            </SidebarMenuBadge>
          ) : null}
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/** On a phone the sidebar is a panel; a link changes the page without a load, so close it. */
function ClosePanelOnNavigation() {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs for each new page.
  useEffect(() => setOpenMobile(false), [pathname, setOpenMobile]);
  return null;
}

/**
 * The admin area: its screens down the side, which fold to icons (or open as a panel on a
 * phone), beside the page. `requestsWaiting` is undefined when the management API is off, and
 * Requests isn't offered then. `defaultOpen` is what the sidebar's cookie says, read on the
 * server so the page arrives as it was left.
 */
export function AdminShell({
  requestsWaiting,
  defaultOpen,
  children,
}: {
  requestsWaiting: number | undefined;
  defaultOpen: boolean;
  children: ReactNode;
}) {
  return (
    // English whatever the page's language, so screen readers read it as English.
    <SidebarProvider
      lang="en"
      className="admin-shell"
      defaultOpen={defaultOpen}
      cookieName={ADMIN_SIDEBAR_COOKIE}
    >
      <ClosePanelOnNavigation />
      <Sidebar label="Admin" closeLabel="Close the admin menu" className="admin-shell__sidebar">
        <SidebarContent>
          <SidebarGroup>
            <SidebarMenu>
              <NavItem page="overview" label="Overview" Icon={LayoutDashboardIcon} />
            </SidebarMenu>
          </SidebarGroup>
          {GROUPS.map((group) => {
            const items = group.items.filter(
              (item) => item.page !== "requests" || requestsWaiting !== undefined,
            );
            return (
              <SidebarGroup key={group.label}>
                <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
                <SidebarMenu>
                  {items.map((item) => (
                    <NavItem
                      key={item.page}
                      {...item}
                      waiting={item.page === "requests" ? requestsWaiting : undefined}
                    />
                  ))}
                </SidebarMenu>
              </SidebarGroup>
            );
          })}
        </SidebarContent>
      </Sidebar>
      {/* The page's main element is PageShell's. */}
      <SidebarMain asChild>
        <div className="admin-shell__page">
          <div className="admin-shell__bar">
            <SidebarTrigger label="Show or hide the admin menu" />
            <span className="admin-shell__area">Admin</span>
          </div>
          {children}
        </div>
      </SidebarMain>
    </SidebarProvider>
  );
}
