"use server";

import { db } from "@repo/db";
import { refresh } from "next/cache";
import * as v from "valibot";
import { getAuth, getPlatformClient, getTwoFactorDomains } from "@/shared/auth/auth";
import { requireAdmin } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import type { MadeDirectoryToken } from "@/shared/ui/directory-token/directory-token";
import { isEmailDomain } from "@/shared/validation/email-domains";
import {
  choosePlatform,
  endSetupLinks,
  makeDirectoryToken,
  ORGANIZATIONS_PATH,
  removeDomainClaim,
  revokeOrganizationDirectoryToken,
} from "../server/organizations";
import type { PlatformState } from "../types";

const RemoveDomainSchema = v.object({
  organizationId: v.pipe(v.string(), v.uuid()),
  domain: v.pipe(v.string(), v.check(isEmailDomain)),
});

/** Removes one domain claim, for a deployment admin. */
export async function removeDomainClaimAction(input: unknown): Promise<{ ok: boolean }> {
  const session = await requireAdmin(ORGANIZATIONS_PATH);
  const parsed = v.safeParse(RemoveDomainSchema, input);
  if (!parsed.success) return { ok: false };
  const result = await traceFlow("admin.organization.domain_remove", () =>
    removeDomainClaim({ db, actorUserId: session.user.id }, parsed.output),
  );
  getTwoFactorDomains().clear();
  refresh();
  return { ok: result.kind === "removed" };
}

const OrganizationSchema = v.object({ organizationId: v.pipe(v.string(), v.uuid()) });

/** Ends an organization's setup links and the setup sessions they started, for an admin. */
export async function endSetupLinksAction(input: unknown): Promise<{ ok: boolean; ended: number }> {
  const session = await requireAdmin(ORGANIZATIONS_PATH);
  const parsed = v.safeParse(OrganizationSchema, input);
  if (!parsed.success) return { ok: false, ended: 0 };
  const { ended } = await traceFlow("admin.organization.setup_links_end", () =>
    endSetupLinks({ db, actorUserId: session.user.id }, parsed.output.organizationId),
  );
  return { ok: true, ended };
}

// Empty for none; otherwise a client id, which choosePlatform checks against the services.
const PlatformSchema = v.object({
  clientId: v.pipe(v.string(), v.trim(), v.maxLength(200)),
});

/** Makes a service the platform, or none. No typed input, so no Turnstile. */
export async function choosePlatformAction(
  previous: PlatformState,
  formData: FormData,
): Promise<PlatformState> {
  const session = await requireAdmin(ORGANIZATIONS_PATH);
  const attempt = previous.attempt + 1;
  const refused = (problem: string) => ({ attempt, saved: false, moved: 0, problem });
  if (!env().oauth.organizationApi) return refused("The organization API is off.");
  const parsed = v.safeParse(PlatformSchema, { clientId: formData.get("clientId") ?? "" });
  if (!parsed.success) return refused("Pick a client from the list.");
  const result = await traceFlow("admin.organization.platform_set", () =>
    choosePlatform(
      { db, actorUserId: session.user.id, platformClient: getPlatformClient() },
      parsed.output.clientId || null,
    ),
  );
  if (result.kind === "not-a-service") {
    return refused("That client isn't a service the admins made, or it's disabled.");
  }
  refresh();
  return { attempt, saved: true, moved: result.moved };
}

const IdSchema = v.pipe(v.string(), v.uuid());

/** A directory sync token for an organization, for an admin: shown once. */
export async function makeDirectoryTokenAction(
  organizationId: unknown,
): Promise<MadeDirectoryToken> {
  const session = await requireAdmin(ORGANIZATIONS_PATH);
  const parsed = v.safeParse(IdSchema, organizationId);
  if (!parsed.success || !env().scim) return { ok: false, problem: "Reload the page." };
  const result = await traceFlow("admin.organization.scim_token_create", () =>
    makeDirectoryToken({ db, api: getAuth().api, actorUserId: session.user.id }, parsed.output),
  );
  if (result.kind === "not-found") {
    return { ok: false, problem: "That organization is gone. Reload the page." };
  }
  if (result.kind === "race") {
    return {
      ok: false,
      problem:
        "Another token was made at the same moment, and it's the one in force. Make a new one to see a token.",
    };
  }
  refresh();
  return { ok: true, token: result.token, expiresAt: result.expiresAt.toISOString() };
}

/** Stops an organization's directory sync token, for an admin. */
export async function revokeDirectoryTokenAction(
  organizationId: unknown,
): Promise<{ ok: boolean }> {
  const session = await requireAdmin(ORGANIZATIONS_PATH);
  const parsed = v.safeParse(IdSchema, organizationId);
  if (!parsed.success || !env().scim) return { ok: false };
  await traceFlow("admin.organization.scim_token_revoke", () =>
    revokeOrganizationDirectoryToken(
      { db, api: getAuth().api, actorUserId: session.user.id },
      parsed.output,
    ),
  );
  refresh();
  return { ok: true };
}
