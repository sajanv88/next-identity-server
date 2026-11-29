import "server-only";
import {
  type ClientRegistrationTokenSummary,
  createClientRegistrationToken,
  db,
  deleteClientRegistrationToken,
  type Executor,
  listClientRegistrationTokens,
} from "@repo/db";
import { newRegistrationToken } from "@/shared/auth/client-registration";
import { requireAdmin } from "@/shared/auth/session";
import type { CreateRegistrationTokenInput } from "../schemas/registration-token";
import type { RegistrationTokenRow } from "../types";
import { CLIENTS_PATH } from "./clients";

// Initial access tokens for dynamic client registration (CLIENT_REGISTRATION=token). An admin
// makes one for whoever sets up an MCP client, and sees it once: only its SHA-256 is stored.

const DAY_MS = 24 * 60 * 60 * 1000;

export function toRegistrationTokenRow(
  token: ClientRegistrationTokenSummary,
  now: Date = new Date(),
): RegistrationTokenRow {
  const status =
    token.expiresAt.getTime() <= now.getTime()
      ? "expired"
      : token.registrations >= token.maxRegistrations
        ? "used-up"
        : "active";
  return {
    id: token.id,
    name: token.name,
    registrations: token.registrations,
    maxRegistrations: token.maxRegistrations,
    status,
    expiresAt: token.expiresAt.toISOString(),
    lastUsedAt: token.lastUsedAt?.toISOString() ?? null,
  };
}

/** Every token, newest first. Checks the admin session itself. */
export async function listRegistrationTokensForAdmin(): Promise<RegistrationTokenRow[]> {
  await requireAdmin(CLIENTS_PATH);
  const now = new Date();
  return (await listClientRegistrationTokens(db)).map((token) =>
    toRegistrationTokenRow(token, now),
  );
}

/** Makes a token and stores its hash. The token itself is only in what's returned. */
export async function createRegistrationToken(
  database: Executor,
  input: CreateRegistrationTokenInput,
  now: Date = new Date(),
): Promise<{ name: string; token: string; expiresAt: string }> {
  const { token, tokenHash } = newRegistrationToken();
  const stored = await createClientRegistrationToken(database, {
    name: input.name,
    tokenHash,
    maxRegistrations: input.maxRegistrations,
    expiresAt: new Date(now.getTime() + input.lifetime * DAY_MS),
  });
  return { name: stored.name, token, expiresAt: stored.expiresAt.toISOString() };
}

/** Revokes a token. The clients it registered stay: disable them one by one if needed. */
export async function revokeRegistrationToken(database: Executor, id: string): Promise<boolean> {
  return deleteClientRegistrationToken(database, id);
}
