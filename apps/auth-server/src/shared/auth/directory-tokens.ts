// An organization's directory sync token: what its IT admin pastes into Okta or Entra ID with
// the base URL. One SCIM connection per organization (the plugin's managed connections, made
// the first time a token is asked for) and one live token on it: a new one replaces the last,
// which stops working at once. Made on the setup page, by the platform, or by an admin.

const SCIM_SCOPES = [
  "scim.users.read",
  "scim.users.write",
  "scim.groups.read",
  "scim.groups.write",
] as const;

/** How long a token works: the plugin wants an end, and a directory runs for months. */
export const DIRECTORY_TOKEN_DAYS = 365;

type Credential = {
  credentialId: string;
  status: string;
  createdAt: Date;
  expiresAt: Date;
  lastUsedAt: Date | null;
};

type Issued = { credential: { credentialId: string; expiresAt: Date }; token: string };

/** One of the plugin's connection events, numbered in the order its changes were made. */
type ConnectionEvent = { sequence: number; type: string; credentialId: string | null };

/** Another token for the organization was made at the same moment, and it's the one in force. */
export class DirectoryTokenRace extends Error {
  constructor() {
    super("Another directory token was made at the same time.");
    this.name = "DirectoryTokenRace";
  }
}

/** The plugin's server-only calls this needs: `auth.api` fits. */
export type DirectoryApi = {
  createSCIMManagedConnection(input: {
    body: {
      creationRequestId: string;
      provisioningDomainId: string;
      actorId: string;
      scopes: readonly (typeof SCIM_SCOPES)[number][];
      expiresAt: Date;
    };
  }): Promise<Issued>;
  listSCIMManagedConnections(input: {
    body: { provisioningDomainId: string };
  }): Promise<{ connections: { connectionId: string; status: string }[] }>;
  getSCIMManagedConnection(input: {
    body: { connectionId: string; provisioningDomainId: string };
  }): Promise<{ credentials: Credential[] }>;
  rotateSCIMManagedCredential(input: {
    body: {
      connectionId: string;
      provisioningDomainId: string;
      actorId: string;
      scopes: readonly (typeof SCIM_SCOPES)[number][];
      expiresAt: Date;
    };
  }): Promise<Issued>;
  listSCIMManagedConnectionEvents(input: {
    body: {
      connectionId: string;
      provisioningDomainId: string;
      limit: number;
      offset: number;
      sortDirection: "desc";
    };
  }): Promise<{ events: ConnectionEvent[] }>;
  revokeSCIMManagedCredential(input: {
    body: {
      connectionId: string;
      provisioningDomainId: string;
      credentialId: string;
      actorId: string;
    };
  }): Promise<unknown>;
};

/** The token in force: when it was made, when it stops, when the directory last used it. */
export type DirectoryToken = { createdAt: Date; expiresAt: Date; lastUsedAt: Date | null };

export function directoryBaseUrl(betterAuthUrl: string): string {
  return `${betterAuthUrl}/api/auth/scim/v2`;
}

async function connectionOf(api: DirectoryApi, organizationId: string) {
  const { connections } = await api.listSCIMManagedConnections({
    body: { provisioningDomainId: organizationId },
  });
  return connections.find((connection) => connection.status === "active")?.connectionId;
}

/** Those not revoked yet; an expired one too, as it still holds one of the plugin's slots. */
async function activeCredentials(api: DirectoryApi, organizationId: string, connectionId: string) {
  const { credentials } = await api.getSCIMManagedConnection({
    body: { connectionId, provisioningDomainId: organizationId },
  });
  return credentials.filter((credential) => credential.status === "active");
}

/** The organization's token in force, if it has one. */
export async function directoryToken(
  api: DirectoryApi,
  organizationId: string,
): Promise<DirectoryToken | null> {
  const connectionId = await connectionOf(api, organizationId);
  if (!connectionId) return null;
  const now = Date.now();
  const [latest] = (await activeCredentials(api, organizationId, connectionId))
    .filter((credential) => credential.expiresAt.getTime() > now)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  return latest
    ? { createdAt: latest.createdAt, expiresAt: latest.expiresAt, lastUsedAt: latest.lastUsedAt }
    : null;
}

/**
 * A new token for the organization's directory, shown once. Any earlier one stops working.
 * `actorId` is recorded by the plugin with the change (e.g. `user:<id>`, `client:<id>`).
 * Throws `DirectoryTokenRace` when another one was made after it, at the same moment.
 */
export async function issueDirectoryToken(
  api: DirectoryApi,
  organizationId: string,
  actorId: string,
): Promise<{ token: string; expiresAt: Date; replaced: boolean }> {
  const expiresAt = new Date(Date.now() + DIRECTORY_TOKEN_DAYS * 24 * 60 * 60 * 1000);
  const body = { provisioningDomainId: organizationId, actorId, scopes: SCIM_SCOPES, expiresAt };
  let connectionId = await connectionOf(api, organizationId);
  if (!connectionId) {
    try {
      // One connection per organization: the plugin keeps creation request ids unique.
      const made = await api.createSCIMManagedConnection({
        body: { ...body, creationRequestId: `organization:${organizationId}` },
      });
      return { token: made.token, expiresAt: made.credential.expiresAt, replaced: false };
    } catch (error) {
      connectionId = await connectionOf(api, organizationId);
      if (!connectionId) throw error;
    }
  }
  const issued = await api.rotateSCIMManagedCredential({ body: { ...body, connectionId } });
  const mine = issued.credential.credentialId;
  // Every active one but the newest, by the plugin's order of rotations (never the replicas'
  // clocks): two requests at once agree on which stays, and the later one's list sees both.
  const active = await activeCredentials(api, organizationId, connectionId);
  const newest = (await newestOf(api, organizationId, connectionId, active)) ?? mine;
  await revoke(
    api,
    organizationId,
    connectionId,
    active.filter((credential) => credential.credentialId !== newest),
    actorId,
  );
  if (newest !== mine) throw new DirectoryTokenRace();
  const now = Date.now();
  const replaced = active.some(
    (credential) => credential.credentialId !== mine && credential.expiresAt.getTime() > now,
  );
  return { token: issued.token, expiresAt: issued.credential.expiresAt, replaced };
}

const EVENT_PAGE = 100;
const MADE = new Set(["credential.issued", "credential.rotated"]);

/** Which of `active` was made last: the latest issue or rotation event that names one. */
async function newestOf(
  api: DirectoryApi,
  organizationId: string,
  connectionId: string,
  active: Credential[],
): Promise<string | undefined> {
  const ids = new Set(active.map((credential) => credential.credentialId));
  for (let offset = 0; ; offset += EVENT_PAGE) {
    const { events } = await api.listSCIMManagedConnectionEvents({
      body: {
        connectionId,
        provisioningDomainId: organizationId,
        limit: EVENT_PAGE,
        offset,
        sortDirection: "desc",
      },
    });
    const made = events
      .toSorted((a, b) => b.sequence - a.sequence)
      .find((event) => MADE.has(event.type) && event.credentialId && ids.has(event.credentialId));
    if (made?.credentialId) return made.credentialId;
    if (events.length < EVENT_PAGE) return undefined;
  }
}

async function revoke(
  api: DirectoryApi,
  organizationId: string,
  connectionId: string,
  credentials: Credential[],
  actorId: string,
) {
  for (const { credentialId } of credentials) {
    await api.revokeSCIMManagedCredential({
      body: { connectionId, provisioningDomainId: organizationId, credentialId, actorId },
    });
  }
}

/** Stops the organization's token; the directory can't reach anything until a new one. */
export async function revokeDirectoryToken(
  api: DirectoryApi,
  organizationId: string,
  actorId: string,
): Promise<boolean> {
  const connectionId = await connectionOf(api, organizationId);
  if (!connectionId) return false;
  const active = await activeCredentials(api, organizationId, connectionId);
  await revoke(api, organizationId, connectionId, active, actorId);
  const now = Date.now();
  return active.some((credential) => credential.expiresAt.getTime() > now);
}
