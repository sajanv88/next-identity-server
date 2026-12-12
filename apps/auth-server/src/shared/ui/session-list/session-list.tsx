import { GlobeIcon, LaptopIcon, SmartphoneIcon, TabletIcon } from "@nuvui/icons";
import {
  Badge,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@nuvui/react";
import type { ReactNode } from "react";
import type { DeviceKind, SessionRow } from "@/shared/auth/devices";
import { rich } from "@/shared/i18n/rich";
import "./session-list.scss";

const ICONS: Record<DeviceKind, typeof LaptopIcon> = {
  computer: LaptopIcon,
  phone: SmartphoneIcon,
  tablet: TabletIcon,
  unknown: GlobeIcon,
};

/** The list's words, in the page's language; English (the admin screens') by default. */
export type SessionListWords = { thisDevice: string; activity: string };

const ENGLISH: SessionListWords = {
  thisDevice: "This device",
  activity: "Signed in {signedIn}, last active {lastActive}",
};

function At({ iso, when }: { iso: string; when: Intl.DateTimeFormat }) {
  return <time dateTime={iso}>{when.format(new Date(iso))} UTC</time>;
}

/**
 * Where an account is signed in: a row per session, with the device, the address and when.
 * `actionFor` puts something at the end of a row (My profile's "Sign out"); the row's title
 * has the id it's given, to name that control.
 */
export function SessionList({
  sessions,
  labelledBy,
  actionFor,
  words = ENGLISH,
  locale = "en",
}: {
  sessions: SessionRow[];
  labelledBy: string;
  actionFor?: ((session: SessionRow, titleId: string) => ReactNode) | undefined;
  words?: SessionListWords | undefined;
  /** For the dates. */
  locale?: string | undefined;
}) {
  const when = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
  return (
    <ItemGroup variant="outline" aria-labelledby={labelledBy}>
      {sessions.map((session) => {
        const Icon = ICONS[session.device.kind];
        const titleId = `session-${session.id}`;
        const action = actionFor?.(session, titleId);
        return (
          <Item key={session.id}>
            <ItemMedia variant="icon">
              <Icon size={16} aria-hidden="true" />
            </ItemMedia>
            <ItemContent>
              <ItemTitle id={titleId}>
                {session.device.label}
                {session.current ? (
                  <Badge intent="success" variant="outline" className="session-list__badge">
                    {words.thisDevice}
                  </Badge>
                ) : null}
              </ItemTitle>
              <ItemDescription>
                {session.ipAddress ? `${session.ipAddress} · ` : null}
                {rich(words.activity, {
                  signedIn: <At iso={session.signedInAt} when={when} />,
                  lastActive: <At iso={session.lastActiveAt} when={when} />,
                })}
              </ItemDescription>
            </ItemContent>
            {action ? <ItemActions>{action}</ItemActions> : null}
          </Item>
        );
      })}
    </ItemGroup>
  );
}
