import { Alert, AlertDescription, AlertTitle } from "@nuvui/react";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { rich } from "@/shared/i18n/rich";
import type { ReturnDestination, SelfRegistration } from "../../types";
import "./return-notice.scss";

type NoticeStrings = Dictionary["consent"]["returnNotice"];

function Destination({ to, t }: { to: ReturnDestination; t: NoticeStrings }) {
  switch (to.kind) {
    case "site":
      return rich(t.site, { host: <strong className="return-notice__host">{to.host}</strong> });
    case "this-device":
      return rich(t.thisDevice, {
        host: <strong className="return-notice__host">{to.host}</strong>,
      });
    case "app":
      return rich(t.app, { scheme: <strong className="return-notice__host">{to.scheme}:</strong> });
  }
}

/**
 * Where the answer sends the browser, for every app: the MCP spec asks for the redirect URI's
 * host to be shown clearly. For an app that registered itself, a note first: its name is its
 * own claim, so the host is what to judge it by.
 */
export function ReturnNotice({
  returnTo,
  selfRegistered,
  t,
}: {
  returnTo: ReturnDestination | undefined;
  selfRegistered: SelfRegistration | undefined;
  t: NoticeStrings;
}) {
  // A discovered app that sends you to a host other than its document's.
  const otherSite =
    selfRegistered?.kind === "document" &&
    returnTo?.kind === "site" &&
    returnTo.host !== selfRegistered.host
      ? returnTo.host
      : undefined;
  return (
    <div className="return-notice">
      {selfRegistered ? (
        // Part of the page, not news: a note, not an alert.
        <Alert intent="warning" role="note">
          <AlertTitle>{t.notAddedTitle}</AlertTitle>
          <AlertDescription>
            {selfRegistered.kind === "document"
              ? rich(t.fromHost, { host: <strong>{selfRegistered.host}</strong> })
              : t.registeredItself}
            {otherSite ? <> {rich(t.otherSite, { host: <strong>{otherSite}</strong> })}</> : null}
            {/* One closing sentence: an app on this device gets its own, not a second one. */}{" "}
            {returnTo?.kind === "this-device" ? t.runsOnDevice : t.trustedOnly}
          </AlertDescription>
        </Alert>
      ) : null}
      {returnTo ? (
        <p className="return-notice__destination">
          <Destination to={returnTo} t={t} />
        </p>
      ) : null}
    </div>
  );
}
