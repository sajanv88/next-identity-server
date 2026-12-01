import { Alert, AlertDescription, AlertTitle } from "@nuvui/react";
import type { ReturnDestination, SelfRegistration } from "../../types";
import "./return-notice.scss";

function Destination({ to }: { to: ReturnDestination }) {
  switch (to.kind) {
    case "site":
      return (
        <>
          Then you go back to <strong className="return-notice__host">{to.host}</strong>.
        </>
      );
    case "this-device":
      return (
        <>
          Then you go back to an app on this device, at{" "}
          <strong className="return-notice__host">{to.host}</strong>.
        </>
      );
    case "app":
      return (
        <>
          Then you go back to the app that opens{" "}
          <strong className="return-notice__host">{to.scheme}:</strong> links.
        </>
      );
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
}: {
  returnTo: ReturnDestination | undefined;
  selfRegistered: SelfRegistration | undefined;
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
          <AlertTitle>Your administrators haven't added this app</AlertTitle>
          <AlertDescription>
            {selfRegistered.kind === "document" ? (
              <>
                It says it's from <strong>{selfRegistered.host}</strong>.
              </>
            ) : (
              <>It registered itself here, so its name is only what it calls itself.</>
            )}
            {otherSite ? (
              <>
                {" "}
                It sends you back to another site, <strong>{otherSite}</strong>.
              </>
            ) : null}
            {/* One closing sentence: an app on this device gets its own, not a second one. */}
            {returnTo?.kind === "this-device"
              ? " It runs on this device: allow it only if you've just started it yourself, from an app you trust."
              : " Allow it only if you started this from an app you trust."}
          </AlertDescription>
        </Alert>
      ) : null}
      {returnTo ? (
        <p className="return-notice__destination">
          <Destination to={returnTo} />
        </p>
      ) : null}
    </div>
  );
}
