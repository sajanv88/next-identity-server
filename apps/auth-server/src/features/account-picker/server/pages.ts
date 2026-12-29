import "server-only";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { db, getOAuthClientPublicInfo } from "@repo/db";
import { notFound } from "next/navigation";
import { keepAdding } from "@/shared/auth/adding-account";
import { authPageHref } from "@/shared/auth/auth-pages";
import {
  authorizeUrlFrom,
  type SearchParamsInput,
  signedOidcQuery,
} from "@/shared/auth/oidc-query";
import { getRememberedAccounts, getSession, redirectToSafePath } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import type { PickerAccount, SelectAccountPageContext } from "../types";

/**
 * What /select-account shows. The OAuth plugin sends an app's `prompt=select_account` here
 * with the signed request; the page shows only what that signature vouches for, as consent
 * does. It offers every account the browser remembers, the active one first. Without a session
 * the request starts again through sign-in.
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
  const active: PickerAccount = {
    sessionId: session.session.id,
    name: user.name,
    email: user.email,
    image: user.image ?? null,
  };
  const others = (await getRememberedAccounts())
    .filter((account) => account.userId !== user.id)
    .map(({ sessionId, name, email, image }) => ({ sessionId, name, email, image }));
  return {
    status: "ready",
    clientName: client.name ?? client.clientId,
    accounts: [active, ...others],
    oidcQuery: query,
    addAccountHref: authPageHref("login", keepAdding(query, true)),
  };
}
