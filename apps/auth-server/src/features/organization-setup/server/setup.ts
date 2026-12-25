import "server-only";
import {
  type Executor,
  getOrganization,
  getSsoProvider,
  recordOrganizationAction,
  redeemSetupLink,
  type SetupTarget,
  setOrganizationRequireSso,
  setupSession,
  ssoProviderAwaitsSetup,
  ssoProviderHasSignedIn,
  startSsoProviderTest,
  turnOnSsoProvider,
  usableSetupLink,
} from "@repo/db";
import {
  addOrganizationProvider,
  nextProviderId,
  type OrganizationProviderInput,
  providerAddresses,
  providerView,
  type SsoProblem,
} from "@/features/sso-admin";
import {
  type DirectoryApi,
  type DirectoryToken,
  DirectoryTokenRace,
  directoryBaseUrl,
  directoryToken,
  issueDirectoryToken,
  revokeDirectoryToken,
} from "@/shared/auth/directory-tokens";
import type { AuthCaller } from "@/shared/auth/endpoint";
import type { IdpFetch } from "@/shared/auth/idp-documents";
import {
  organizationDomainRecord,
  verifyOrganizationDomains,
} from "@/shared/auth/organization-domains";
import { hashSetupSecret, newSetupSecret, SETUP_PAGE } from "@/shared/auth/setup-links";
import type { ServerEnv } from "@/shared/config/env";

// The setup page's work, for one organization at a time: the one its link was for. Nothing here
// reads or changes another organization, or any account. Each function takes what it needs, so
// tests drive them with the harness.

/** How long a test sign-in through a provider that isn't on yet may take. */
export const SETUP_TEST_MINUTES = 15;

export type SetupDeps = {
  db: Executor;
  env: Pick<ServerEnv, "betterAuthUrl" | "betterAuthSecret" | "isProduction">;
  /** Ends the sessions the organization's policies no longer allow, once they've tightened. */
  endPolicySessions: (organizationId: string) => Promise<unknown>;
  fetchIdp?: IdpFetch;
  resolveTxt?: (name: string) => Promise<string[][]>;
  /** With SCIM=true: the SCIM plugin's server calls, for the directory sync step. */
  directory?: DirectoryApi | undefined;
};

export type { SetupTarget };

/** Who the link is for, while it can still be used. Looking doesn't use it. */
export async function linkTarget(
  db: Executor,
  token: string,
  platformClientId: string | null,
): Promise<SetupTarget | undefined> {
  const target = platformClientId ? await usableSetupLink(db, hashSetupSecret(token)) : undefined;
  return target?.createdByClient === platformClientId ? target : undefined;
}

/** Uses the link: a new setup session's secret, for this browser's cookie, until it expires. */
export async function useLink(
  db: Executor,
  token: string,
  platformClientId: string | null,
): Promise<{ secret: string; expiresAt: Date } | undefined> {
  if (!platformClientId) return undefined;
  const secret = newSetupSecret("nss");
  const used = await redeemSetupLink(
    db,
    hashSetupSecret(token),
    hashSetupSecret(secret),
    platformClientId,
  );
  return used && { secret, expiresAt: used.expiresAt };
}

/**
 * The organization a setup session's secret is for, while it lasts and the platform that made
 * its link is still the platform.
 */
export async function sessionTarget(
  db: Executor,
  secret: string,
  platformClientId: string | null,
): Promise<SetupTarget | undefined> {
  return platformClientId ? setupSession(db, hashSetupSecret(secret), platformClientId) : undefined;
}

export type SetupProvider = {
  providerId: string;
  name: string;
  protocol: "oidc" | "saml";
  /** Signs people in. */
  on: boolean;
  /** Added here and never on yet: this page may test it and turn it on. */
  awaitsSetup: boolean;
  /** Someone has signed in through it: it may be turned on. */
  signedIn: boolean;
  /** What the IdP's app is given. */
  redirectUri: string | undefined;
  acsUrl: string | undefined;
  entityId: string | undefined;
  requestSigningCertificate: string | undefined;
};

export type SetupView = {
  organizationName: string;
  expiresAt: Date;
  requireSso: boolean;
  domains: { domain: string; verified: boolean; record: { name: string; value: string } }[];
  providers: SetupProvider[];
  /** The id a new provider gets, and the addresses its IdP needs before it's added. */
  next: { providerId: string } & ReturnType<typeof providerAddresses>;
  /** With SCIM=true: where its IdP sends, and the token in force (never the token itself). */
  directory: { url: string; token: DirectoryToken | null } | undefined;
};

/** Everything the page shows: this organization's domains and providers, and nothing else. */
export async function setupView(deps: SetupDeps, target: SetupTarget): Promise<SetupView> {
  const organization = await getOrganization(deps.db, target.organizationId);
  if (!organization) throw new Error("The setup session's organization is gone.");
  const providers = await Promise.all(
    organization.providers.map(async ({ providerId }) => {
      const provider = await getSsoProvider(deps.db, providerId);
      if (!provider) return undefined;
      const view = providerView(deps, provider, organization);
      return {
        providerId,
        name: view.name,
        protocol: view.protocol,
        on: !view.disabled,
        awaitsSetup: await ssoProviderAwaitsSetup(deps.db, providerId),
        signedIn: await ssoProviderHasSignedIn(deps.db, providerId),
        redirectUri: view.oidc?.redirectUri,
        acsUrl: view.saml?.acsUrl,
        entityId: view.saml?.entityId,
        requestSigningCertificate: view.saml?.requestSigningCertificate,
      } satisfies SetupProvider;
    }),
  );
  const providerId = await nextProviderId(deps.db, organization.name);
  return {
    organizationName: organization.name,
    expiresAt: target.expiresAt,
    requireSso: organization.requireSso,
    domains: organization.domains.map(({ domain, verified }) => ({
      domain,
      verified,
      record: organizationDomainRecord(deps.env.betterAuthSecret, organization.id, domain),
    })),
    providers: providers.filter((provider) => provider !== undefined),
    next: { providerId, ...providerAddresses(deps.env.betterAuthUrl, providerId) },
    directory:
      deps.directory && target.directorySync
        ? {
            url: directoryBaseUrl(deps.env.betterAuthUrl),
            token: await directoryToken(deps.directory, organization.id),
          }
        : undefined,
  };
}

function record(
  deps: SetupDeps,
  target: SetupTarget,
  action:
    | "organization.domains_verified"
    | "organization.provider_add"
    | "organization.provider_on"
    | "organization.require_sso"
    | "organization.scim_token_create"
    | "organization.scim_token_rotate"
    | "organization.scim_token_revoke",
  detail?: string,
) {
  if (!target.createdByClient) return Promise.resolve();
  return recordOrganizationAction(deps.db, {
    organizationId: target.organizationId,
    action,
    actor: { clientId: target.createdByClient },
    actingUser: target.actingUser ?? undefined,
    detail,
  });
}

/** Looks for each domain's record now; marks those found. */
export async function checkRecords(
  deps: SetupDeps,
  target: SetupTarget,
): Promise<{ missing: string[] }> {
  const before = await getOrganization(deps.db, target.organizationId);
  const checked = await verifyOrganizationDomains(
    {
      db: deps.db,
      secret: deps.env.betterAuthSecret,
      ...(deps.resolveTxt ? { resolveTxt: deps.resolveTxt } : {}),
    },
    target.organizationId,
  );
  const missing = checked?.missing ?? [];
  const newly = (before?.domains ?? [])
    .filter(({ domain, verified }) => !verified && !missing.includes(domain))
    .map(({ domain }) => domain);
  if (newly.length > 0) {
    await record(deps, target, "organization.domains_verified", newly.join(","));
    await deps.endPolicySessions(target.organizationId);
  }
  return { missing };
}

export type SetupResult = { ok: true } | { ok: false; problem: SsoProblem | SetupProblem };

export type SetupProblem =
  | "one-provider"
  | "not-yours"
  | "admins-own"
  | "not-verified"
  | "not-tested"
  | "none-on"
  | "unreachable"
  | "directory-off"
  | "token-race";

/** Its company's identity provider, off until it's tested. One per organization here. */
export async function addProvider(
  deps: SetupDeps,
  target: SetupTarget,
  input: OrganizationProviderInput,
): Promise<SetupResult> {
  const organization = await getOrganization(deps.db, target.organizationId);
  if (!organization) return { ok: false, problem: "not-found" };
  if (organization.providers.length > 0) return { ok: false, problem: "one-provider" };
  // The id is the server's, from the organization's name: the one the page showed the IdP's
  // addresses for. Any other is refused, never taken from the form.
  if (input.providerId !== (await nextProviderId(deps.db, organization.name))) {
    return { ok: false, problem: "id-taken" };
  }
  const added = await addOrganizationProvider(deps, target.organizationId, input);
  if (!added.ok) return added;
  await record(deps, target, "organization.provider_add", added.providerId);
  return { ok: true };
}

/**
 * One of this organization's providers that still waits for its setup: no other organization's,
 * and none an admin added, or turned off after it was on.
 */
async function pendingProvider(
  deps: SetupDeps,
  target: SetupTarget,
  providerId: string,
): Promise<SetupProblem | undefined> {
  const organization = await getOrganization(deps.db, target.organizationId);
  if (!organization?.providers.some((provider) => provider.providerId === providerId)) {
    return "not-yours";
  }
  return (await ssoProviderAwaitsSetup(deps.db, providerId)) ? undefined : "admins-own";
}

/**
 * A test sign-in through a provider that isn't on yet: opens a window of SETUP_TEST_MINUTES in
 * which it may sign someone in, then starts the sign-in, which comes back to the setup page.
 */
export async function startTest(
  deps: SetupDeps,
  target: SetupTarget,
  call: AuthCaller,
  providerId: string,
): Promise<{ ok: true; url: string } | { ok: false; problem: SsoProblem | SetupProblem }> {
  const refused = await pendingProvider(deps, target, providerId);
  if (refused) return { ok: false, problem: refused };
  const organization = await getOrganization(deps.db, target.organizationId);
  if (!organization?.domains.some((domain) => domain.verified)) {
    return { ok: false, problem: "not-verified" };
  }
  const until = new Date(Date.now() + SETUP_TEST_MINUTES * 60 * 1000);
  await startSsoProviderTest(deps.db, providerId, until);
  const result = await call({
    path: "/sign-in/sso",
    body: {
      providerId,
      callbackURL: `${SETUP_PAGE}?tested=${encodeURIComponent(providerId)}`,
      errorCallbackURL: SETUP_PAGE,
    },
  });
  const url = result.ok ? result.data.url : undefined;
  return typeof url === "string" && /^https?:\/\//.test(url)
    ? { ok: true, url }
    : { ok: false, problem: "unreachable" };
}

/** Turns a provider on, once someone has signed in through it. */
export async function turnOn(
  deps: SetupDeps,
  target: SetupTarget,
  providerId: string,
): Promise<SetupResult> {
  const refused = await pendingProvider(deps, target, providerId);
  if (refused) return { ok: false, problem: refused };
  if (!(await ssoProviderHasSignedIn(deps.db, providerId))) {
    return { ok: false, problem: "not-tested" };
  }
  await turnOnSsoProvider(deps.db, providerId);
  await record(deps, target, "organization.provider_on", providerId);
  await deps.endPolicySessions(target.organizationId);
  return { ok: true };
}

/** Whether its people must sign in through its SSO: only once a provider is on. */
export async function setRequireSso(
  deps: SetupDeps,
  target: SetupTarget,
  requireSso: boolean,
): Promise<SetupResult> {
  const organization = await getOrganization(deps.db, target.organizationId);
  if (!organization) return { ok: false, problem: "not-found" };
  if (requireSso && !organization.providers.some((provider) => !provider.disabled)) {
    return { ok: false, problem: "none-on" };
  }
  if (organization.requireSso !== requireSso) {
    await setOrganizationRequireSso(deps.db, organization.id, requireSso);
    await record(deps, target, "organization.require_sso", requireSso ? "on" : "off");
    if (requireSso) await deps.endPolicySessions(organization.id);
  }
  return { ok: true };
}

/** Who the plugin records for a change made here: the platform whose link this was. */
function setupActor(target: SetupTarget) {
  return `setup:${target.createdByClient ?? "unknown"}`;
}

/**
 * Its directory sync token, shown once: once a domain is proven, since the directory reaches
 * only the accounts at proven domains. Any earlier token stops working.
 */
export async function makeDirectoryToken(
  deps: SetupDeps,
  target: SetupTarget,
): Promise<{ ok: true; token: string; expiresAt: Date } | { ok: false; problem: SetupProblem }> {
  if (!deps.directory || !target.directorySync) return { ok: false, problem: "directory-off" };
  const organization = await getOrganization(deps.db, target.organizationId);
  if (!organization?.domains.some((domain) => domain.verified)) {
    return { ok: false, problem: "not-verified" };
  }
  let issued: Awaited<ReturnType<typeof issueDirectoryToken>>;
  try {
    issued = await issueDirectoryToken(deps.directory, organization.id, setupActor(target));
  } catch (error) {
    if (error instanceof DirectoryTokenRace) return { ok: false, problem: "token-race" };
    throw error;
  }
  await record(
    deps,
    target,
    issued.replaced ? "organization.scim_token_rotate" : "organization.scim_token_create",
  );
  return { ok: true, token: issued.token, expiresAt: issued.expiresAt };
}

/** Stops its directory sync token. */
export async function revokeSetupDirectoryToken(
  deps: SetupDeps,
  target: SetupTarget,
): Promise<SetupResult> {
  if (!deps.directory || !target.directorySync) return { ok: false, problem: "directory-off" };
  if (await revokeDirectoryToken(deps.directory, target.organizationId, setupActor(target))) {
    await record(deps, target, "organization.scim_token_revoke");
  }
  return { ok: true };
}
