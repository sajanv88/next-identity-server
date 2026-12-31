// Writes the SDKs' shared webhook vectors: tokens this server signs, as each SDK's
// verifyWebhook must accept them, and the tokens it must refuse with RFC 8935's error code.
// Runs only when asked: WRITE_WEBHOOK_VECTORS=1 pnpm exec vitest run webhook-vectors
// Only public keys go into the file: the server's from /jwks, and a throwaway key's for the
// refusals the server can't sign.
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { exportJWK, generateKeyPair, type JSONWebKeySet, SignJWT, UnsecuredJWT } from "jose";
import { afterEach, describe, it, vi } from "vitest";
import { BASE_URL, createHarness } from "@/shared/auth/test-harness";
import { eventPayload, eventTypeUri, type Person } from "./events";
import { VERIFICATION_EVENT_TYPE } from "./verification";

const OUT = resolve(__dirname, "../../../../../packages/nextidp/test/webhook-vectors.json");
const SIGNED_AT = new Date("2026-12-29T12:00:00Z");
const CLIENT_ID = "billing";
const PERSON: Person = { email: "alice@acme.example", emailVerified: true, name: "Alice Smith" };
const USER_ID = "5b1c2f9e-3d4a-4e6b-9f10-2a7c8d9e0f12";

describe.skipIf(!process.env.WRITE_WEBHOOK_VECTORS)("webhook vectors", () => {
  afterEach(() => vi.useRealTimers());

  it("writes them", async () => {
    const h = await createHarness();
    const serverJwks = (await (
      await h.browser().request("GET", "/api/auth/jwks")
    ).json()) as JSONWebKeySet;

    vi.useFakeTimers({ toFake: ["Date"] });
    const sign = async (
      at: Date,
      audience: string,
      events: Record<string, Record<string, unknown>>,
    ) => {
      vi.setSystemTime(at);
      const jti = crypto.randomUUID();
      const { token } = await h.auth.api.signSecurityEvent({ body: { audience, jti, events } });
      return { token, jti };
    };
    const minutes = (count: number) => new Date(SIGNED_AT.getTime() + count * 60_000);

    const created = eventPayload(
      "user.created",
      { user_id: USER_ID, via: "sign_up" },
      SIGNED_AT,
      PERSON,
    );
    const disabled = eventPayload(
      "user.disabled",
      { user_id: USER_ID, until: "2027-01-01T00:00:00.000Z" },
      SIGNED_AT,
      undefined,
    );
    const valid = [];
    for (const [type, uri, payload] of [
      ["user.created", eventTypeUri(BASE_URL, "user.created"), created],
      ["user.disabled", eventTypeUri(BASE_URL, "user.disabled"), disabled],
      ["verification", VERIFICATION_EVENT_TYPE, { state: "dGVzdC1zdGF0ZQ" }],
    ] as const) {
      const { token, jti } = await sign(SIGNED_AT, CLIENT_ID, { [uri]: payload });
      valid.push({ name: type, token, type, uri, jti, payload });
    }

    // A key of its own, in the vectors' JWKS, for what the server never signs.
    const extra = await generateKeyPair("RS256", { extractable: true });
    const unknown = await generateKeyPair("RS256");
    const extraJwk = {
      ...(await exportJWK(extra.publicKey)),
      kid: "vectors-extra",
      alg: "RS256",
      use: "sig",
    };
    const forged = (
      key: CryptoKey,
      kid: string,
      claims: Record<string, unknown>,
      typ = "secevent+jwt",
    ) =>
      new SignJWT({
        events: { [eventTypeUri(BASE_URL, "user.created")]: { user_id: USER_ID } },
        ...claims,
      })
        .setProtectedHeader({ alg: "RS256", kid, typ })
        .setIssuer(String(claims.iss ?? BASE_URL))
        .setAudience(CLIENT_ID)
        .setIssuedAt(Math.floor(SIGNED_AT.getTime() / 1000))
        .sign(key);
    const withJti = { jti: crypto.randomUUID() };

    const [, payloadPart = "", signature = ""] = valid[0]?.token.split(".") ?? [];
    const altered = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
    altered.events[eventTypeUri(BASE_URL, "user.created")].user_id = "someone-else";
    const header = valid[0]?.token.split(".")[0] ?? "";
    const tampered = `${header}.${Buffer.from(JSON.stringify(altered)).toString("base64url")}.${signature}`;

    const invalid = [
      {
        name: "for another service",
        token: (await sign(SIGNED_AT, "crm", { [VERIFICATION_EVENT_TYPE]: { state: "x" } })).token,
        err: "invalid_audience",
      },
      {
        name: "signed ten minutes ago",
        token: (await sign(minutes(-10), CLIENT_ID, { [VERIFICATION_EVENT_TYPE]: { state: "x" } }))
          .token,
        err: "invalid_request",
      },
      {
        name: "signed ten minutes from now",
        token: (await sign(minutes(10), CLIENT_ID, { [VERIFICATION_EVENT_TYPE]: { state: "x" } }))
          .token,
        err: "invalid_request",
      },
      {
        name: "no event",
        token: (await sign(SIGNED_AT, CLIENT_ID, {})).token,
        err: "invalid_request",
      },
      { name: "tampered", token: tampered, err: "authentication_failed" },
      {
        name: "signed by a key the issuer doesn't publish",
        token: await forged(unknown.privateKey, "vectors-unknown", withJti),
        err: "invalid_key",
      },
      {
        name: "from another issuer",
        token: await forged(extra.privateKey, "vectors-extra", {
          ...withJti,
          iss: "https://auth.evil.example",
        }),
        err: "invalid_issuer",
      },
      {
        name: "not a security event token",
        token: await forged(extra.privateKey, "vectors-extra", withJti, "JWT"),
        err: "invalid_request",
      },
      {
        name: "no jti",
        token: await forged(extra.privateKey, "vectors-extra", {}),
        err: "invalid_request",
      },
      {
        name: "unsigned",
        token: new UnsecuredJWT({
          events: { [VERIFICATION_EVENT_TYPE]: {} },
          jti: crypto.randomUUID(),
        })
          .setIssuer(BASE_URL)
          .setAudience(CLIENT_ID)
          .setIssuedAt(Math.floor(SIGNED_AT.getTime() / 1000))
          .encode(),
        err: "authentication_failed",
      },
    ];

    const vectors = {
      about:
        "Security Event Tokens signed by Next-Identity Server (and a few made to be refused), for each SDK's verifyWebhook. Written by apps/auth-server/src/shared/webhooks/webhook-vectors.test.ts; keep the copies the same.",
      issuer: BASE_URL,
      clientId: CLIENT_ID,
      now: Math.floor(SIGNED_AT.getTime() / 1000) + 5,
      maxAge: 300,
      jwks: { keys: [...serverJwks.keys, extraJwk] },
      valid,
      invalid,
    };
    writeFileSync(OUT, `${JSON.stringify(vectors, null, 2)}\n`);
  });
});
