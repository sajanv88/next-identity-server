// A deployment admin's directory sync tokens on /admin/organizations, through the real
// configuration: made for support, replaced, revoked, each recorded under the admin.

import { createOrganization, listOrganizationActions } from "@repo/db";
import { beforeAll, describe, expect, it } from "vitest";
import { BASE_URL, createHarness } from "@/shared/auth/test-harness";
import {
  type DirectoryDeps,
  directoryTokens,
  makeDirectoryToken,
  revokeOrganizationDirectoryToken,
} from "./server/organizations";

type Harness = Awaited<ReturnType<typeof createHarness>>;

describe("directory sync tokens for an admin", () => {
  let h: Harness;
  let deps: DirectoryDeps;
  let acme: string;

  const directory = async (token: string) =>
    (
      await h.auth.handler(
        new Request(`${BASE_URL}/api/auth/scim/v2/Users`, {
          headers: { authorization: `Bearer ${token}`, "x-forwarded-for": "192.0.2.9, 10.0.0.2" },
        }),
      )
    ).status;

  beforeAll(async () => {
    h = await createHarness({ scim: { tokenSecret: "scim-token-secret-0123456789abcdefghij" } });
    await h.auth.api.signUpEmail({
      body: { email: "ops@localtest.me", password: "correct horse battery staple", name: "Ops" },
    });
    const { rows } = await h.sql("select id from users where email = 'ops@localtest.me'");
    deps = { db: h.database, api: h.auth.api, actorUserId: (rows[0] as { id: string }).id };
    const made = await createOrganization(h.database, { name: "Acme", domains: [] });
    if (made.status !== "created") throw new Error("not created");
    acme = made.id;
  });

  it("makes one, replaces it, revokes it, and says what's in force", async () => {
    expect((await directoryTokens(deps.api, [acme])).get(acme)).toBeNull();
    const first = await makeDirectoryToken(deps, acme);
    if (first.kind !== "made") throw new Error(first.kind);
    expect(await directory(first.token)).toBe(200);
    expect((await directoryTokens(deps.api, [acme])).get(acme)).toMatchObject({
      expiresAt: first.expiresAt,
      lastUsedAt: expect.any(Date),
    });

    const second = await makeDirectoryToken(deps, acme);
    if (second.kind !== "made") throw new Error(second.kind);
    expect(await directory(first.token)).toBe(401);
    expect(await revokeOrganizationDirectoryToken(deps, acme)).toEqual({ revoked: true });
    expect(await directory(second.token)).toBe(401);
    expect(await revokeOrganizationDirectoryToken(deps, acme)).toEqual({ revoked: false });

    const history = await listOrganizationActions(h.database, acme);
    expect(history.map((row) => [row.action, row.actorName])).toEqual([
      ["organization.scim_token_revoke", "Ops"],
      ["organization.scim_token_rotate", "Ops"],
      ["organization.scim_token_create", "Ops"],
    ]);
  });

  it("refuses an organization that isn't there", async () => {
    expect(await makeDirectoryToken(deps, crypto.randomUUID())).toEqual({ kind: "not-found" });
  });
});
