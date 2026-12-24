// The setup page's directory sync step, through the real configuration: its token is made once a
// domain is proven, replaced, and revoked, each recorded under the link's platform.

import {
  createOrganization,
  listOrganizationActions,
  markOrganizationDomainsVerified,
  type SetupTarget,
} from "@repo/db";
import { beforeAll, describe, expect, it } from "vitest";
import { BASE_URL, createHarness } from "@/shared/auth/test-harness";
import {
  makeDirectoryToken,
  revokeSetupDirectoryToken,
  type SetupDeps,
  setupView,
} from "./server/setup";

type Harness = Awaited<ReturnType<typeof createHarness>>;

describe("directory sync on the setup page", () => {
  let h: Harness;
  let deps: SetupDeps;
  let target: SetupTarget;

  const directory = async (token: string) =>
    (
      await h.auth.handler(
        new Request(`${BASE_URL}/api/auth/scim/v2/Users`, {
          headers: { authorization: `Bearer ${token}`, "x-forwarded-for": "192.0.2.9, 10.0.0.2" },
        }),
      )
    ).status;

  const actions = async () =>
    (await listOrganizationActions(h.database, target.organizationId))
      .filter((row) => row.action.startsWith("organization.scim"))
      .map((row) => [row.action, row.actorClientId]);

  beforeAll(async () => {
    h = await createHarness({ scim: { tokenSecret: "scim-token-secret-0123456789abcdefghij" } });
    deps = {
      db: h.database,
      env: h.env,
      endPolicySessions: h.endPolicySessions,
      directory: h.auth.api,
    };
    const made = await createOrganization(h.database, {
      name: "Acme",
      createdByClient: "platform",
      domains: ["acme.example"],
    });
    if (made.status !== "created") throw new Error("not created");
    target = {
      organizationId: made.id,
      organizationName: "Acme",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      createdByClient: "platform",
      actingUser: "it-admin",
      directorySync: true,
    };
  });

  it("is neither shown nor usable through a link made without the directory scope", async () => {
    const without = { ...target, directorySync: false };
    expect((await setupView(deps, without)).directory).toBeUndefined();
    expect(await makeDirectoryToken(deps, without)).toEqual({
      ok: false,
      problem: "directory-off",
    });
    expect(await revokeSetupDirectoryToken(deps, without)).toEqual({
      ok: false,
      problem: "directory-off",
    });
  });

  it("waits for a proven domain", async () => {
    expect(await makeDirectoryToken(deps, target)).toEqual({ ok: false, problem: "not-verified" });
    expect((await setupView(deps, target)).directory).toEqual({
      url: `${BASE_URL}/api/auth/scim/v2`,
      token: null,
    });
  });

  it("makes a token, replaces it, and revokes it, each recorded", async () => {
    await markOrganizationDomainsVerified(h.database, target.organizationId, ["acme.example"]);
    const first = await makeDirectoryToken(deps, target);
    if (!first.ok) throw new Error(first.problem);
    expect(await directory(first.token)).toBe(200);
    expect((await setupView(deps, target)).directory?.token).toMatchObject({
      expiresAt: first.expiresAt,
    });

    const second = await makeDirectoryToken(deps, target);
    if (!second.ok) throw new Error(second.problem);
    expect(await directory(first.token)).toBe(401);
    expect(await directory(second.token)).toBe(200);

    expect(await revokeSetupDirectoryToken(deps, target)).toEqual({ ok: true });
    expect(await directory(second.token)).toBe(401);
    expect((await setupView(deps, target)).directory?.token).toBeNull();
    // Newest first, as the organization's history lists them.
    expect(await actions()).toEqual([
      ["organization.scim_token_revoke", "platform"],
      ["organization.scim_token_rotate", "platform"],
      ["organization.scim_token_create", "platform"],
    ]);
  });

  it("has no step without SCIM", async () => {
    const { directory: _, ...withoutScim } = deps;
    expect((await setupView(withoutScim, target)).directory).toBeUndefined();
    expect(await makeDirectoryToken(withoutScim, target)).toEqual({
      ok: false,
      problem: "directory-off",
    });
  });
});
