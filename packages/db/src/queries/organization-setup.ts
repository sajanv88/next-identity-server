import { and, eq, gt, isNull } from "drizzle-orm";
import type { Executor } from "../executor";
import { organizationSetupLinks, organizations } from "../schema";

// Setup links: the platform asks for one for an organization; its admin opens it once, which
// turns it into a setup session in that browser until the link would have expired. Only hashes
// of the link's token and the session's cookie are kept. The caller makes and hashes them.

export type NewSetupLink = {
  organizationId: string;
  tokenHash: string;
  expiresAt: Date;
  createdByClient: string;
  actingUser?: string | undefined;
};

export async function createSetupLink(db: Executor, link: NewSetupLink): Promise<void> {
  await db.insert(organizationSetupLinks).values({
    organizationId: link.organizationId,
    tokenHash: link.tokenHash,
    expiresAt: link.expiresAt,
    createdByClient: link.createdByClient,
    actingUser: link.actingUser ?? null,
  });
}

export type SetupTarget = {
  organizationId: string;
  organizationName: string;
  expiresAt: Date;
  /** Who asked for the link: what's done with it is recorded as theirs. */
  createdByClient: string | null;
  actingUser: string | null;
};

/** A link that can still be used: not used yet, not expired. Reading it doesn't use it. */
export async function usableSetupLink(
  db: Executor,
  tokenHash: string,
): Promise<SetupTarget | undefined> {
  const [row] = await db
    .select({
      organizationId: organizationSetupLinks.organizationId,
      organizationName: organizations.name,
      expiresAt: organizationSetupLinks.expiresAt,
      createdByClient: organizationSetupLinks.createdByClient,
      actingUser: organizationSetupLinks.actingUser,
    })
    .from(organizationSetupLinks)
    .innerJoin(organizations, eq(organizations.id, organizationSetupLinks.organizationId))
    .where(
      and(
        eq(organizationSetupLinks.tokenHash, tokenHash),
        isNull(organizationSetupLinks.usedAt),
        gt(organizationSetupLinks.expiresAt, new Date()),
      ),
    );
  return row;
}

/**
 * Uses the link, once: it becomes the setup session whose cookie hashes to `sessionHash`. One
 * update decides, so two browsers can't both use it. Undefined when it's used or expired.
 */
export async function redeemSetupLink(
  db: Executor,
  tokenHash: string,
  sessionHash: string,
): Promise<{ organizationId: string; expiresAt: Date } | undefined> {
  const [row] = await db
    .update(organizationSetupLinks)
    .set({ usedAt: new Date(), sessionHash })
    .where(
      and(
        eq(organizationSetupLinks.tokenHash, tokenHash),
        isNull(organizationSetupLinks.usedAt),
        gt(organizationSetupLinks.expiresAt, new Date()),
      ),
    )
    .returning({
      organizationId: organizationSetupLinks.organizationId,
      expiresAt: organizationSetupLinks.expiresAt,
    });
  return row;
}

/** The organization a setup session is for, while it lasts. */
export async function setupSession(
  db: Executor,
  sessionHash: string,
): Promise<SetupTarget | undefined> {
  const [row] = await db
    .select({
      organizationId: organizationSetupLinks.organizationId,
      organizationName: organizations.name,
      expiresAt: organizationSetupLinks.expiresAt,
      createdByClient: organizationSetupLinks.createdByClient,
      actingUser: organizationSetupLinks.actingUser,
    })
    .from(organizationSetupLinks)
    .innerJoin(organizations, eq(organizations.id, organizationSetupLinks.organizationId))
    .where(
      and(
        eq(organizationSetupLinks.sessionHash, sessionHash),
        gt(organizationSetupLinks.expiresAt, new Date()),
      ),
    );
  return row;
}

/** Ends a setup session before its time: the admin said they're done. */
export async function endSetupSession(db: Executor, sessionHash: string): Promise<void> {
  await db
    .update(organizationSetupLinks)
    .set({ expiresAt: new Date() })
    .where(eq(organizationSetupLinks.sessionHash, sessionHash));
}
