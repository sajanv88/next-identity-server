// A deployment admin's side of organizations: choosing the platform's client, and the emergency
// removal of a domain claim or of an organization's setup links.
import {
  createOrganization,
  createSetupLink,
  getOrganization,
  listOrganizationActions,
  markOrganizationDomainsVerified,
} from "@repo/db";
import { beforeAll, describe, expect, it } from "vitest";
import { createHarness } from "@/shared/auth/test-harness";
import { choosePlatform, endSetupLinks, removeDomainClaim } from "./server/organizations";

type Harness = Awaited<ReturnType<typeof createHarness>>;

describe("removing a domain claim", () => {
  let h: Harness;
  let adminId: string;
  let organizationId: string;

  beforeAll(async () => {
    h = await createHarness();
    await h.auth.api.signUpEmail({
      body: { email: "ops@localtest.me", password: "correct horse battery staple", name: "Ops" },
    });
    const { rows } = await h.sql(
      "update users set role = 'admin' where email = 'ops@localtest.me' returning id",
    );
    adminId = (rows[0] as { id: string }).id;
    const made = await createOrganization(h.database, {
      name: "Acme",
      createdByClient: "platform",
      domains: ["acme.example", "acme.test"],
    });
    if (made.status !== "created") throw new Error("not created");
    organizationId = made.id;
    await markOrganizationDomainsVerified(h.database, organizationId, ["acme.example"]);
  });

  it("takes the domain away and records who did it", async () => {
    const deps = { db: h.database, actorUserId: adminId };
    expect(await removeDomainClaim(deps, { organizationId, domain: "acme.example" })).toEqual({
      kind: "removed",
    });
    expect((await getOrganization(h.database, organizationId))?.domains).toEqual([
      { domain: "acme.test", verified: false, legacyProviderId: null },
    ]);
    expect(await removeDomainClaim(deps, { organizationId, domain: "acme.example" })).toEqual({
      kind: "not-found",
    });
    expect(await listOrganizationActions(h.database, organizationId)).toMatchObject([
      { action: "organization.domain_remove", actorName: "Ops", detail: "acme.example" },
    ]);
  });

  it("ends the organization's setup links, and records how many were live", async () => {
    await createSetupLink(h.database, {
      organizationId,
      tokenHash: "link-1",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      createdByClient: "platform",
    });
    const deps = { db: h.database, actorUserId: adminId };
    expect(await endSetupLinks(deps, organizationId)).toEqual({ ended: 1 });
    expect(await endSetupLinks(deps, organizationId)).toEqual({ ended: 0 });
    expect((await listOrganizationActions(h.database, organizationId))[0]).toMatchObject({
      action: "organization.setup_links_end",
      actorName: "Ops",
      detail: "0",
    });
  });
});

describe("choosing the platform's client", () => {
  let h: Harness;
  let adminId: string;

  beforeAll(async () => {
    h = await createHarness();
    await h.auth.api.signUpEmail({
      body: { email: "ops@localtest.me", password: "correct horse battery staple", name: "Ops" },
    });
    const { rows } = await h.sql(
      "update users set role = 'admin' where email = 'ops@localtest.me' returning id",
    );
    adminId = (rows[0] as { id: string }).id;
    const service = "{client_credentials}";
    await h.sql(
      `insert into oauth_clients (client_id, name, redirect_uris, grant_types, reference_id, disabled)
       values ('platform-a', 'Platform', '{}', $1, 'admins', false),
              ('platform-b', 'Platform, new secret', '{}', $1, 'admins', false),
              ('switched-off', 'Off', '{}', $1, 'admins', true),
              ('web-app', 'Web', '{https://app.example/cb}', '{authorization_code}', 'admins', false),
              ('registered', 'Registered', '{}', $1, null, false)`,
      [service],
    );
  });

  it("takes only a service the admins made that's on, or none", async () => {
    const deps = { db: h.database, actorUserId: adminId, platformClient: h.platformClient };
    for (const clientId of ["switched-off", "web-app", "registered", "nobody"]) {
      expect(await choosePlatform(deps, clientId)).toEqual({ kind: "not-a-service" });
    }
    expect(await h.platformClient.get()).toBeNull();
    expect(await choosePlatform(deps, "platform-a")).toEqual({ kind: "chosen", moved: 0 });
    expect(await h.platformClient.get()).toBe("platform-a");
    expect(await choosePlatform(deps, null)).toEqual({ kind: "chosen", moved: 0 });
    expect(await h.platformClient.get()).toBeNull();
  });

  it("moves the platform's organizations to the client chosen next", async () => {
    const deps = { db: h.database, actorUserId: adminId, platformClient: h.platformClient };
    await choosePlatform(deps, "platform-a");
    const made = await createOrganization(h.database, {
      name: "Initech",
      createdByClient: "platform-a",
      domains: ["initech.example"],
    });
    if (made.status !== "created") throw new Error("not created");
    expect(await choosePlatform(deps, "platform-b")).toEqual({ kind: "chosen", moved: 1 });
    expect((await getOrganization(h.database, made.id))?.createdByClient).toBe("platform-b");
    expect(await h.platformClient.get()).toBe("platform-b");
  });
});
