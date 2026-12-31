import { claimDisableLapses, type Executor } from "@repo/db";
import type { WebhookEvents } from "./emitter";

// A timed disable ends by itself: Better Auth only clears it at the person's next sign-in, so
// nothing else would tell a service. Each end is claimed once across replicas and sent as
// user.enabled, dated when it ended.

const SWEEP_MS = 60_000;
const BATCH = 100;

export async function announceDisableLapses(
  database: Executor,
  webhooks: WebhookEvents,
  now: Date = new Date(),
): Promise<number> {
  let announced = 0;
  // Until a batch comes back short: a backlog (after downtime, say) goes in one sweep.
  for (;;) {
    const lapses = await claimDisableLapses(database, now, BATCH);
    await Promise.all(
      lapses.map(({ userId, endsAt }) =>
        webhooks.emit("user.enabled", { user_id: userId, expired: true }, { occurredAt: endsAt }),
      ),
    );
    announced += lapses.length;
    if (lapses.length < BATCH) return announced;
  }
}

/** Now and every minute, in every replica. The timer doesn't keep the process alive. */
export function scheduleDisableLapses(database: Executor, webhooks: WebhookEvents): void {
  const run = () =>
    void announceDisableLapses(database, webhooks).catch((error: unknown) => {
      const code =
        error && typeof error === "object" && "code" in error ? String(error.code) : "unknown";
      console.error(JSON.stringify({ level: "error", msg: "disable ends not announced", code }));
    });
  run();
  setInterval(run, SWEEP_MS).unref();
}
