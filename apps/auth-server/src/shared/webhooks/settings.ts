import { type CachedRead, createCachedRead } from "@/shared/config/cached-read";

export const WEBHOOK_SETTINGS_TTL_MS = 30_000;

/**
 * Whether webhooks are on, read at most every 30 seconds; the webhooks screen clears it after a
 * change. Off while it can't be read yet.
 */
export function createWebhookSettings(
  load: () => Promise<{ enabled: boolean }>,
): CachedRead<boolean> {
  return createCachedRead(async () => (await load()).enabled, false, {
    ttlMs: WEBHOOK_SETTINGS_TTL_MS,
    onError: (error) => {
      const code =
        error && typeof error === "object" && "code" in error ? String(error.code) : "unknown";
      console.error(JSON.stringify({ level: "error", msg: "webhook settings unreadable", code }));
    },
  });
}
