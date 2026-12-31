import {
  ArrowRightIcon,
  BriefcaseIcon,
  BuildingIcon,
  GlobeIcon,
  GridIcon,
  InboxIcon,
  LanguagesIcon,
  SendIcon,
  UsersIcon,
} from "@nuvui/icons";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  FormattedNumber,
  Skeleton,
  Stat,
  StatDescription,
  StatLabel,
  StatValue,
  VisuallyHidden,
} from "@nuvui/react";
import { db } from "@repo/db";
import Link from "next/link";
import type { ReactNode } from "react";
import { requireAdmin } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import { PageHeader } from "@/shared/ui/page-header/page-header";
import { ADMIN_PAGES, type AdminPage } from "../../paths";
import { type AdminOverviewCounts, adminOverviewCounts } from "../../server/overview";
import "./admin-overview.scss";
import { getWebhookSettings } from "@/shared/auth/auth";
import { getLocaleSettings } from "@/shared/i18n/settings-cache";

const TITLE = "Admin";
const DESCRIPTION = "Everything you look after on this server, in one place.";

type Tile = {
  page: Exclude<AdminPage, "overview">;
  title: string;
  about: string;
  Icon: typeof UsersIcon;
  /** What the number counts, and a line under it. */
  stat: (counts: AdminOverviewCounts) => { label: string; value: number; note: string };
  /** The link's words, which say where it goes. */
  open: string;
};

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

const TILES: Tile[] = [
  {
    page: "users",
    title: "Users",
    about: "Find people, disable or enable them, require two-factor, change roles.",
    Icon: UsersIcon,
    stat: ({ users }) => ({
      label: "Accounts",
      value: users.total,
      note:
        users.disabled > 0
          ? `${users.disabled} ${plural(users.disabled, "is", "are")} disabled`
          : "None disabled",
    }),
    open: "Manage users",
  },
  {
    page: "organizations",
    title: "Organizations",
    about: "Customer companies: the email domains each proved it owns, and its company sign-in.",
    Icon: BriefcaseIcon,
    stat: ({ organizations }) => ({
      label: "Organizations",
      value: organizations,
      note: organizations > 0 ? "Known to this server" : "None yet",
    }),
    open: "See organizations",
  },
  {
    page: "requests",
    title: "Requests",
    about: "What services asked to do to an account, waiting for an admin to decide.",
    Icon: InboxIcon,
    stat: ({ requests = 0 }) => ({
      label: "Waiting",
      value: requests,
      note: requests > 0 ? "Waiting for a decision" : "Nothing to decide",
    }),
    open: "Decide requests",
  },
  {
    page: "clients",
    title: "OIDC clients",
    about: "Apps that sign people in through this server, and services that call its APIs.",
    Icon: GridIcon,
    stat: ({ clients }) => ({
      label: "Clients",
      value: clients,
      note: clients > 0 ? "Registered on this server" : "None registered yet",
    }),
    open: "Manage clients",
  },
  {
    page: "origins",
    title: "Trusted origins",
    about: "Sites that may post to sign-in with people's cookies, and be sent back to after it.",
    Icon: GlobeIcon,
    stat: ({ origins }) => ({
      label: "Origins",
      value: origins.deployment + origins.added,
      note: `${origins.deployment} from the deployment, ${origins.added} added here`,
    }),
    open: "Manage trusted origins",
  },
  {
    page: "webhooks",
    title: "Webhooks",
    about: "Services told when accounts, sign-ins, apps and trusted origins change.",
    Icon: SendIcon,
    stat: ({ webhooks }) => ({
      label: "Webhooks",
      value: webhooks.total,
      note: webhooks.on ? "Sending" : "Off: nothing is sent",
    }),
    open: "Manage webhooks",
  },
  {
    page: "sso",
    title: "Single sign-on",
    about: "Companies whose people sign in through their own identity provider.",
    Icon: BuildingIcon,
    stat: ({ sso }) => ({
      label: "Providers",
      value: sso.total,
      note:
        sso.total === 0
          ? "None added yet"
          : `${sso.ready} ${plural(sso.ready, "signs", "sign")} people in`,
    }),
    open: "Manage single sign-on",
  },
  {
    page: "languages",
    title: "Languages",
    about: "The languages of the sign-in pages, My profile and the emails people get.",
    Icon: LanguagesIcon,
    stat: ({ languages }) => ({
      label: "Languages on",
      value: languages.enabled,
      note: `${languages.defaultName} by default`,
    }),
    open: "Manage languages",
  },
];

/** The tiles this server offers: Requests only with the management API on. */
function tilesFor(managementApi: boolean): Tile[] {
  return TILES.filter((tile) => tile.page !== "requests" || managementApi);
}

function TileCard({ tile, children }: { tile: Tile; children: ReactNode }) {
  const { Icon } = tile;
  return (
    <Card className="admin-overview__card">
      <CardHeader>
        <span className="admin-overview__icon" aria-hidden="true">
          <Icon size={20} />
        </span>
        <CardTitle asChild>
          <h2>{tile.title}</h2>
        </CardTitle>
        <CardDescription>{tile.about}</CardDescription>
      </CardHeader>
      <CardContent>{children}</CardContent>
      <CardFooter>
        <Button asChild intent="secondary" size="sm">
          <Link href={ADMIN_PAGES[tile.page]}>
            {tile.open}
            <ArrowRightIcon size={16} aria-hidden="true" />
          </Link>
        </Button>
      </CardFooter>
    </Card>
  );
}

/**
 * The overview while its counts load: the route's loading.tsx. Prerendered at build time, when
 * there are no settings, so it shows the cards every server has (Requests comes with the page).
 */
export function AdminOverviewSkeleton() {
  return (
    <>
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <div className="admin-overview" aria-busy="true">
        <VisuallyHidden role="status">Loading the overview</VisuallyHidden>
        {tilesFor(false).map((tile) => (
          <TileCard key={tile.page} tile={tile}>
            <div className="admin-overview__placeholder" aria-hidden="true">
              <Skeleton shape="text" className="admin-overview__placeholder-label" />
              <Skeleton className="admin-overview__placeholder-value" />
              <Skeleton shape="text" className="admin-overview__placeholder-note" />
            </div>
          </TileCard>
        ))}
      </div>
    </>
  );
}

/** A grid of cards, one an area, with its count and the way there. Checks the admin itself. */
export async function AdminOverview() {
  await requireAdmin(ADMIN_PAGES.overview);
  const settings = env();
  const managementApi = settings.oauth.managementResource !== undefined;
  const counts = await adminOverviewCounts(db, {
    managementApi,
    deploymentOrigins: settings.trustedOrigins.length,
    locales: await getLocaleSettings(),
    webhooksOn: await getWebhookSettings().get(),
  });
  return (
    <>
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <div className="admin-overview">
        {tilesFor(managementApi).map((tile) => {
          const stat = tile.stat(counts);
          return (
            <TileCard key={tile.page} tile={tile}>
              <Stat variant="plain">
                <StatLabel>{stat.label}</StatLabel>
                <StatValue>
                  <FormattedNumber value={stat.value} />
                </StatValue>
                <StatDescription>{stat.note}</StatDescription>
              </Stat>
            </TileCard>
          );
        })}
      </div>
    </>
  );
}
