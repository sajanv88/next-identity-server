import "server-only";
import { countClientGrants, db, getOAuthClientById, listClientGrants } from "@repo/db";
import { notFound } from "next/navigation";
import { type GrantRow, toGrantRow } from "@/features/user-admin";
import { requireAdmin } from "@/shared/auth/session";
import { type PageWindow, pageOffset, pageWindow } from "@/shared/validation/paging";
import { clientPath } from "../paths";
import type { ClientRow } from "../types";
import { toClientRow } from "./clients";

export const CLIENT_GRANTS_PER_PAGE = 10;

export type ClientPage = PageWindow & { client: ClientRow; grants: GrantRow[] };

/** A client and a page of the people with access to it. Checks the admin session itself. */
export async function clientPageForAdmin(id: string, page: number): Promise<ClientPage> {
  await requireAdmin(clientPath(id));
  const client = await getOAuthClientById(db, id);
  if (!client) notFound();
  const now = new Date();
  const window = pageWindow(
    page,
    await countClientGrants(db, client.clientId, now),
    CLIENT_GRANTS_PER_PAGE,
  );
  const grants = await listClientGrants(db, client.clientId, {
    limit: CLIENT_GRANTS_PER_PAGE,
    offset: pageOffset(window),
    now,
  });
  return { ...window, client: toClientRow(client), grants: grants.map(toGrantRow) };
}
