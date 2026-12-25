import type { Metadata } from "next";
import { notFound } from "next/navigation";
import * as v from "valibot";
import { CLIENTS_LIST_PATH, ClientScreen, clientPath } from "@/features/oidc-clients";
import { requireAdmin } from "@/shared/auth/session";
import { PageNumberSchema } from "@/shared/validation/paging";

export const metadata: Metadata = { title: "OIDC client" };

// Blocks on the session check by design (see the (app) layout).
export const instant = false;

const IdSchema = v.pipe(v.string(), v.uuid());

export default async function OidcClientPage({
  params,
  searchParams,
}: PageProps<"/admin/clients/[id]">) {
  const { id } = await params;
  const parsed = v.safeParse(IdSchema, id);
  await requireAdmin(parsed.success ? clientPath(parsed.output) : CLIENTS_LIST_PATH);
  if (!parsed.success) notFound();
  const page = v.parse(PageNumberSchema, (await searchParams).page);
  return <ClientScreen id={parsed.output} page={page} />;
}
