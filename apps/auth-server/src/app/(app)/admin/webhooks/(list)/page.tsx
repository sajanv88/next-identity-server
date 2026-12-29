import type { Metadata } from "next";
import { WEBHOOKS_PATH, WebhooksScreen } from "@/features/webhooks";
import { requireAdmin } from "@/shared/auth/session";

export const metadata: Metadata = { title: "Webhooks" };

// Blocks on the session check by design (see the (app) layout).
export const instant = false;

export default async function WebhooksPage() {
  await requireAdmin(WEBHOOKS_PATH);
  return <WebhooksScreen />;
}
