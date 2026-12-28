import "server-only";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { db, getOAuthClientPublicInfo } from "@repo/db";
import { notFound } from "next/navigation";
import {
  authorizeUrlFrom,
  type SearchParamsInput,
  signedOidcQuery,
} from "@/shared/auth/oidc-query";
import { getSession, redirectToSafePath } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import type { SelectAccountPageContext } from "../types";

/**
 * What /select-account shows. The OAuth plugin sends an app's `prompt=select_account` here
 * with the signed request; the page shows only what that signature vouches for, as consent
 * does. Without a session the request starts again through sign-in.
 */
export async function selectAccountPageContext(
  searchParams: SearchParamsInput,
): Promise<SelectAccountPageContext> {
  const { accountPicker, betterAuthSecret } = env();
  if (!accountPicker) notFound();

  const query = signedOidcQuery(searchParams);
  if (!query) return { status: "invalid" };
  const restartUrl = authorizeUrlFrom(query);
  if (!(await verifyOAuthQueryParams(query, betterAuthSecret))) {
    return { status: "expired", restartUrl };
  }

  const session = await getSession();
  if (!session) redirectToSafePath(restartUrl ?? "/");

  const clientId = new URLSearchParams(query).get("client_id") ?? "";
  const client = await getOAuthClientPublicInfo(db, clientId);
  if (!client || client.disabled) return { status: "invalid" };

  const { user } = session;
  return {
    status: "ready",
    clientName: client.name ?? client.clientId,
    account: { name: user.name, email: user.email, image: user.image ?? null },
    oidcQuery: query,
  };
}
