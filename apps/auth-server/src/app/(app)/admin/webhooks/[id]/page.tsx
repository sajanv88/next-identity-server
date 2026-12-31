import type { Metadata } from "next";
import { notFound } from "next/navigation";
import * as v from "valibot";
import { WEBHOOKS_PATH, WebhookScreen, webhookPath } from "@/features/webhooks";
import { requireAdmin } from "@/shared/auth/session";
import { PageNumberSchema } from "@/shared/validation/paging";

export const metadata: Metadata = { title: "Webhook" };

// Blocks on the session check by design (see the (app) layout).
export const instant = false;

const IdSchema = v.pipe(v.string(), v.uuid());

export default async function WebhookPage({
  params,
  searchParams,
}: PageProps<"/admin/webhooks/[id]">) {
  const { id } = await params;
  const parsed = v.safeParse(IdSchema, id);
  await requireAdmin(parsed.success ? webhookPath(parsed.output) : WEBHOOKS_PATH);
  if (!parsed.success) notFound();
  const page = v.parse(PageNumberSchema, (await searchParams).page);
  return <WebhookScreen id={parsed.output} page={page} />;
}
