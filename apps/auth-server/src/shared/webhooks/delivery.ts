import {
  activeAdminEmails,
  type ClaimedDelivery,
  claimWebhookDeliveries,
  claimWebhookFailureNotice,
  type DeliveryAnswer,
  deleteWebhookDeliveriesBefore,
  type Executor,
  endWebhookDelivery,
  markWebhookDelivered,
  retryWebhookDelivery,
} from "@repo/db";
import type { CachedRead } from "@/shared/config/cached-read";
import type { ServerEnv } from "@/shared/config/env";
import { type EmailContent, webhookFailedTemplate } from "@/shared/email";
import { eventTypeUri, WEBHOOKS_PAGE, type WebhookEventType } from "./events";
import type { SecurityEvent } from "./signing";
import type { DeliveryResult, SendSecurityEvent } from "./transport";

// Sends what's due, in every replica: rows are claimed with `for update skip locked`, so two
// replicas never send the same one. At least once: a delivery is retried 15 minutes, 1 hour and
// 8 hours after the attempt before, then it has failed and the admins get an email.

export const RETRY_DELAYS_MS = [15 * 60_000, 60 * 60_000, 8 * 60 * 60_000] as const;
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
const CLAIM_MS = 60_000;
const BATCH = 20;
const PER_WEBHOOK = 4;
const NOTICE_QUIET_MS = 60 * 60_000;
const POLL_MS = 10_000;

export type WebhookSender = {
  /** Sends everything due now; how many it tried. */
  runDue(): Promise<number>;
  /** Asks for a round soon, after an event was written. */
  kick(): void;
  /** Waits for the rounds started so far. */
  settled(): Promise<void>;
};

export type WebhookSenderDeps = {
  database: Executor;
  env: Pick<ServerEnv, "appName" | "emailLogoUrl" | "betterAuthUrl">;
  enabled: CachedRead<boolean>;
  sign: (event: SecurityEvent) => Promise<string>;
  send: SendSecurityEvent;
  sendEmail: (to: string, email: Promise<EmailContent>) => void;
  now?: () => Date;
};

// The receiver's word is kept only when it's one of these: never text it chose.
const RFC8935_ERRORS = new Set([
  "invalid_request",
  "invalid_key",
  "invalid_issuer",
  "invalid_audience",
  "authentication_failed",
  "access_denied",
]);

type Outcome =
  | { kind: "delivered"; status: number }
  | { kind: "retry" | "refused"; answer: DeliveryAnswer };

/** RFC 8935: a 2xx is delivered; its 400 refuses, unless the receiver's keys are behind. */
function outcomeOf(result: DeliveryResult): Outcome {
  if (result.kind !== "answered") {
    return { kind: "retry", answer: { status: null, problem: result.kind } };
  }
  const { status, err } = result;
  if (status >= 200 && status < 300) return { kind: "delivered", status };
  if (status === 400 && err === "invalid_key") {
    return { kind: "retry", answer: { status, problem: "invalid_key" } };
  }
  if (status >= 500 || status === 429 || status === 408) {
    return { kind: "retry", answer: { status, problem: "rejected" } };
  }
  const problem = err && RFC8935_ERRORS.has(err) ? err : "refused";
  return { kind: "refused", answer: { status, problem } };
}

function describe(answer: DeliveryAnswer): string {
  if (answer.status !== null) return `the endpoint answered ${answer.status}`;
  if (answer.problem === "timeout") return "the endpoint didn't answer within 10 seconds";
  if (answer.problem === "private-address") return "the URL points to a private address";
  return "the endpoint couldn't be reached";
}

function logged(msg: string) {
  return (error: unknown) => {
    const code =
      error && typeof error === "object" && "code" in error ? String(error.code) : "unknown";
    console.error(JSON.stringify({ level: "error", msg, code }));
  };
}

export function createWebhookSender({
  database,
  env,
  enabled,
  sign,
  send,
  sendEmail,
  now = () => new Date(),
}: WebhookSenderDeps): WebhookSender {
  async function tellAdmins(delivery: ClaimedDelivery, answer: DeliveryAnswer, refused: boolean) {
    const webhook = await claimWebhookFailureNotice(database, delivery.webhookId, {
      now: now(),
      quietMs: NOTICE_QUIET_MS,
    });
    if (!webhook) return;
    for (const admin of await activeAdminEmails(database, now())) {
      sendEmail(
        admin,
        webhookFailedTemplate({
          appName: env.appName,
          logoUrl: env.emailLogoUrl,
          service: webhook.clientName ?? webhook.clientId,
          url: webhook.url,
          event: delivery.eventType,
          attempts: delivery.attempts,
          lastAnswer: describe(answer),
          refused,
          webhookUrl: `${env.betterAuthUrl}${WEBHOOKS_PAGE}/${delivery.webhookId}`,
        }),
      );
    }
  }

  async function deliver(delivery: ClaimedDelivery) {
    let outcome: Outcome;
    try {
      const token = await sign({
        audience: delivery.clientId,
        jti: delivery.jti,
        events: {
          [eventTypeUri(env.betterAuthUrl, delivery.eventType as WebhookEventType)]:
            delivery.payload,
        },
      });
      outcome = outcomeOf(await send(delivery.url, token));
    } catch (error) {
      logged("webhook delivery failed")(error);
      outcome = { kind: "retry", answer: { status: null, problem: "unreachable" } };
    }
    if (outcome.kind === "delivered") {
      await markWebhookDelivered(database, delivery, outcome.status, now());
      return;
    }
    const delay = RETRY_DELAYS_MS[delivery.attempts - 1];
    if (outcome.kind === "retry" && delay !== undefined) {
      await retryWebhookDelivery(
        database,
        delivery.id,
        outcome.answer,
        new Date(now().getTime() + delay),
      );
      return;
    }
    const refused = outcome.kind === "refused";
    await endWebhookDelivery(database, delivery.id, refused ? "refused" : "failed", outcome.answer);
    await tellAdmins(delivery, outcome.answer, refused);
  }

  async function runDue(): Promise<number> {
    if (!(await enabled.get())) return 0;
    let tried = 0;
    for (;;) {
      const claimed = await claimWebhookDeliveries(database, {
        now: now(),
        claimMs: CLAIM_MS,
        limit: BATCH,
        perWebhook: PER_WEBHOOK,
      });
      tried += claimed.length;
      await Promise.all(
        claimed.map((delivery) => deliver(delivery).catch(logged("webhook delivery failed"))),
      );
      if (claimed.length < BATCH) return tried;
    }
  }

  // One round at a time; a kick during a round asks for one more after it.
  let round: Promise<void> | undefined;
  let again = false;
  function start() {
    if (round) {
      again = true;
      return;
    }
    round = runDue()
      .then(() => undefined, logged("webhook round failed"))
      .finally(() => {
        round = undefined;
        if (again) {
          again = false;
          start();
        }
      });
  }

  return {
    runDue,
    kick: start,
    async settled() {
      while (round) await round;
    },
  };
}

/** Sends what's due now and every 10 seconds, in every replica. */
export function scheduleWebhookSending(sender: WebhookSender): void {
  sender.kick();
  setInterval(() => sender.kick(), POLL_MS).unref();
}

export const WEBHOOK_RETENTION_DAYS = 30;
const SWEEP_MS = 60 * 60_000;

/** Deletes deliveries older than 30 days, now and hourly. */
export function scheduleWebhookCleanup(database: Executor): void {
  const sweep = async () => {
    const cutoff = new Date(Date.now() - WEBHOOK_RETENTION_DAYS * 24 * 60 * 60_000);
    let deleted = 0;
    for (;;) {
      const batch = await deleteWebhookDeliveriesBefore(database, cutoff);
      deleted += batch;
      if (batch === 0) break;
    }
    if (deleted > 0) {
      console.warn(JSON.stringify({ level: "info", msg: "webhook deliveries cleaned", deleted }));
    }
  };
  const run = () => sweep().catch(logged("webhook cleanup failed"));
  void run();
  setInterval(run, SWEEP_MS).unref();
}
