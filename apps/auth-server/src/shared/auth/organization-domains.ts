import "server-only";
import { createHmac } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { type Executor, getOrganization, markOrganizationDomainsVerified } from "@repo/db";

// An organization proves it owns an email domain with a TXT record only it can know: an HMAC of
// BETTER_AUTH_SECRET over the organization and the domain. Domains verified before
// organizations existed were proven with their SSO provider's record, which is still accepted
// for them (`legacyProviderId`), so nobody has to change their DNS.

export type DomainRecord = { name: string; value: string };

/** Where an organization's record goes, under the domain. */
export const DOMAIN_RECORD_NAME = "_next-identity";

/** The record an organization creates to prove a domain is its own. */
export function organizationDomainRecord(
  secret: string,
  organizationId: string,
  domain: string,
): DomainRecord {
  const token = createHmac("sha256", secret)
    .update(`organization-domain:${organizationId}:${domain}`)
    .digest("base64url")
    .slice(0, 32);
  return { name: `${DOMAIN_RECORD_NAME}.${domain}`, value: `next-identity-domain=${token}` };
}

/** The record an SSO provider's domains were proven with before organizations: still accepted. */
export function legacyProviderDomainRecord(
  secret: string,
  providerId: string,
  domain: string,
): DomainRecord {
  const token = createHmac("sha256", secret)
    .update(`sso-domain:${providerId}:${domain}`)
    .digest("base64url")
    .slice(0, 32);
  return { name: `_next-identity-sso.${domain}`, value: `next-identity-sso=${token}` };
}

function resolveTxt(name: string): Promise<string[][]> {
  return new Resolver({ timeout: 3_000, tries: 2 }).resolveTxt(name);
}

export type DomainCheckDeps = {
  db: Executor;
  secret: string;
  resolveTxt?: (name: string) => Promise<string[][]>;
};

async function hasRecord(
  lookup: (name: string) => Promise<string[][]>,
  record: DomainRecord,
): Promise<boolean> {
  const found = await lookup(record.name).catch(() => []);
  // A long record can come back in pieces.
  return found.some((chunks) => chunks.join("") === record.value);
}

/**
 * Looks up the record of each of the organization's unverified domains, and marks the ones
 * found. Returns the domains still missing theirs, or undefined when there's no organization.
 */
export async function verifyOrganizationDomains(
  deps: DomainCheckDeps,
  organizationId: string,
): Promise<{ missing: string[] } | undefined> {
  const organization = await getOrganization(deps.db, organizationId);
  if (!organization) return undefined;
  const lookup = deps.resolveTxt ?? resolveTxt;
  const found: string[] = [];
  const missing: string[] = [];
  for (const { domain, verified, legacyProviderId } of organization.domains) {
    if (verified) continue;
    const proven =
      (await hasRecord(lookup, organizationDomainRecord(deps.secret, organizationId, domain))) ||
      (legacyProviderId !== null &&
        (await hasRecord(
          lookup,
          legacyProviderDomainRecord(deps.secret, legacyProviderId, domain),
        )));
    (proven ? found : missing).push(domain);
  }
  await markOrganizationDomainsVerified(deps.db, organizationId, found);
  return { missing };
}
