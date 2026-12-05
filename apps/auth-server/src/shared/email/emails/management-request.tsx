import {
  type Brand,
  EmailAction,
  EmailLayout,
  EmailNote,
  EmailText,
} from "../components/email-layout";

export type ManagementRequestProps = Brand & {
  /** The service that asked, by its client's name. */
  service: string;
  /** What it asked, as a phrase after "asked to": "disable Ada Lovelace (ada@example.com)". */
  asked: string;
  /** Why, as the service wrote it, or none. */
  reason?: string | undefined;
  /** How many requests wait for an admin, this one included. */
  waiting: number;
  /** When this one expires if nobody decides, as the email says it ("11 December 2026"). */
  expires: string;
  /** The requests screen. */
  requestsUrl: string;
};

export const managementRequestSubject = "A service's request is waiting for an admin";

/**
 * To every admin, when a service files a request through the management API: nothing happens
 * to the account until one of them approves it, so it says what was asked and where to decide.
 */
export default function ManagementRequest({
  appName,
  logoUrl,
  service,
  asked,
  reason,
  waiting,
  expires,
  requestsUrl,
}: ManagementRequestProps) {
  return (
    <EmailLayout
      appName={appName}
      logoUrl={logoUrl}
      fallbackUrl={requestsUrl}
      preview={`${service} asked to ${asked}.`}
      heading={managementRequestSubject}
    >
      <EmailText>
        {service} asked to {asked}. Nothing happens to the account until an administrator approves
        it.
      </EmailText>
      {reason ? <EmailText>Their reason: {reason}</EmailText> : null}
      <EmailText>
        {waiting > 1
          ? `${waiting} requests are waiting for an administrator now. This one expires on ${expires} if nobody decides.`
          : `It expires on ${expires} if nobody decides.`}
      </EmailText>
      <EmailAction href={requestsUrl}>Review the request</EmailAction>
      <EmailNote>
        You're getting this because you're an administrator of {appName}. Requests this service
        files in the next five minutes don't send another email; you'll find them on the same
        screen.
      </EmailNote>
    </EmailLayout>
  );
}

ManagementRequest.PreviewProps = {
  appName: "Next-Identity Server",
  service: "Billing console",
  asked: "disable Alan Turing (alan@example.com) until 3 January 2027, 00:00 UTC",
  reason: "Chargeback on invoice 2041",
  waiting: 2,
  expires: "11 December 2026",
  requestsUrl: "http://auth.localtest.me:3000/admin/requests",
} satisfies ManagementRequestProps;
