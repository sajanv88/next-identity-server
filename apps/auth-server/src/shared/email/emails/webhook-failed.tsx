import {
  type Brand,
  EmailAction,
  EmailLayout,
  EmailNote,
  EmailText,
} from "../components/email-layout";

export type WebhookFailedProps = Brand & {
  /** The service the webhook belongs to, by its client's name, else its client ID. */
  service: string;
  url: string;
  /** The event type that couldn't be delivered: "user.created". */
  event: string;
  attempts: number;
  /** "the endpoint answered 500", "the endpoint couldn't be reached". */
  lastAnswer: string;
  /** The receiver refused the event, so it isn't tried again. */
  refused: boolean;
  /** The webhook's page. */
  webhookUrl: string;
};

export const webhookFailedSubject = "A webhook couldn't be delivered";

/**
 * To every admin, when a delivery fails for good: after its last retry, or at once when the
 * receiver refused it. One email covers the webhook's failures for an hour.
 */
export default function WebhookFailed({
  appName,
  logoUrl,
  service,
  url,
  event,
  attempts,
  lastAnswer,
  refused,
  webhookUrl,
}: WebhookFailedProps) {
  const tries = attempts === 1 ? "once" : `${attempts} times`;
  return (
    <EmailLayout
      appName={appName}
      logoUrl={logoUrl}
      fallbackUrl={webhookUrl}
      preview={`A ${event} event for ${service} wasn't delivered.`}
      heading={webhookFailedSubject}
    >
      <EmailText>
        A {event} event for {service} wasn't delivered to {url}.{" "}
        {refused
          ? `The endpoint refused it (${lastAnswer}), so it won't be sent again.`
          : `It was tried ${tries}, and the last time ${lastAnswer}.`}
      </EmailText>
      <EmailText>
        The webhook stays on. Once the endpoint is fixed, resend the failed deliveries from the
        webhook's page.
      </EmailText>
      <EmailAction href={webhookUrl}>Open the webhook</EmailAction>
      <EmailNote>
        You're getting this because you're an administrator of {appName}. Other deliveries to this
        webhook that fail in the next hour don't send another email.
      </EmailNote>
    </EmailLayout>
  );
}

WebhookFailed.PreviewProps = {
  appName: "Next-Identity Server",
  service: "Billing console",
  url: "https://billing.example.com/identity-events",
  event: "user.created",
  attempts: 4,
  lastAnswer: "the endpoint answered 503",
  refused: false,
  webhookUrl: "http://auth.localtest.me:3000/admin/webhooks/0f2d6a1e-3c4b-4f6e-9a7d-2b8c1e5f4a90",
} satisfies WebhookFailedProps;
