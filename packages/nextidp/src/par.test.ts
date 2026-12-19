// Pushed authorization requests (RFC 9126, `pushedAuthorization`): the sign-in's parameters
// posted to the PAR endpoint first, the browser sent to authorize with only client_id and the
// request_uri, and a sign-in that can't push answered 503, never sent the ordinary way.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APP_URL,
  Browser,
  CLIENT_ID,
  type FakeIssuer,
  fakeIssuer,
  ISSUER,
  SECRET,
} from "../test/fake-issuer.js";
import type { IdpOptions } from "./config.js";
import type { IdpError } from "./errors.js";
import { createIdp } from "./idp.js";

let issuer: FakeIssuer;
let errors: IdpError[];

async function useIssuer(options: Parameters<typeof fakeIssuer>[0] = {}) {
  issuer = await fakeIssuer(options);
  vi.stubGlobal("fetch", issuer.fetch);
}

beforeEach(async () => {
  errors = [];
  await useIssuer();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function client(options: IdpOptions = {}) {
  return createIdp({
    issuer: ISSUER,
    clientId: CLIENT_ID,
    appUrl: APP_URL,
    secret: SECRET,
    env: {},
    onError: (error) => errors.push(error),
    ...options,
  });
}

async function login(auth: ReturnType<typeof client>, browser = new Browser(), query = "") {
  const response = browser.take(await auth.handler(browser.get(`${APP_URL}/auth/login${query}`)));
  const location = response.headers.get("location");
  return { response, authorize: location ? new URL(location) : undefined };
}

/** The parameters the last push carried, and how it authenticated. */
function lastPush() {
  const calls = issuer.calls("/par");
  const call = calls.at(-1);
  return {
    count: calls.length,
    form: Object.fromEntries(new URLSearchParams(call?.body)),
    authorization: call?.headers.get("authorization") ?? null,
  };
}

describe("pushedAuthorization: true", () => {
  it("pushes every parameter and sends the browser with client_id and request_uri only", async () => {
    const { response, authorize } = await login(
      client({ pushedAuthorization: true, resource: "https://api.example.test" }),
      new Browser(),
      "?prompt=login&login_hint=ada%40acme.test&ui_locales=ta&organization=5d0c7a52-58a5-4c8e-9a35-2f6f0f7b1c01",
    );
    expect(response.status).toBe(302);
    expect(`${authorize?.origin}${authorize?.pathname}`).toBe(`${ISSUER}/authorize`);
    expect([...(authorize?.searchParams.keys() ?? [])]).toEqual(["client_id", "request_uri"]);
    expect(authorize?.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(authorize?.searchParams.get("request_uri")).toMatch(
      /^urn:ietf:params:oauth:request_uri:/,
    );

    const push = lastPush();
    expect(push.count).toBe(1);
    expect(push.form).toMatchObject({
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: `${APP_URL}/auth/callback`,
      scope: "openid profile email offline_access",
      code_challenge_method: "S256",
      resource: "https://api.example.test",
      prompt: "login",
      login_hint: "ada@acme.test",
      ui_locales: "ta",
      organization: "5d0c7a52-58a5-4c8e-9a35-2f6f0f7b1c01",
    });
    expect(push.form.state).toMatch(/^[\w-]{43}$/);
    expect(push.form.nonce).toMatch(/^[\w-]{43}$/);
    expect(push.form.code_challenge).toMatch(/^[\w-]{43}$/);
    // The sign-in cookie is set as for any sign-in.
    expect(response.headers.getSetCookie()[0]).toMatch(/^__Host-nextidp\.flow=/);
  });

  it("finishes the sign-in when the code comes back", async () => {
    const auth = client({ pushedAuthorization: true });
    const browser = new Browser();
    const { authorize } = await login(auth, browser);
    const code = issuer.issueCode(authorize?.toString() ?? "");
    const state = lastPush().form.state ?? "";
    const callback = `${APP_URL}/auth/callback?${new URLSearchParams({ code, state })}`;
    const done = browser.take(await auth.handler(browser.get(callback)));
    expect(done.status).toBe(302);
    expect((await auth.getSession(browser.header))?.user.id).toBe("user-1");
  });

  it("authenticates a public client by client_id alone", async () => {
    await login(client({ pushedAuthorization: true }));
    const push = lastPush();
    expect(push.authorization).toBeNull();
    expect(push.form.client_id).toBe(CLIENT_ID);
  });

  it("authenticates a confidential client with Basic, as at the token endpoint", async () => {
    await login(client({ pushedAuthorization: true, clientSecret: "s3cr:et" }));
    const push = lastPush();
    expect(push.authorization).toBe(
      `Basic ${btoa(`${CLIENT_ID}:${encodeURIComponent("s3cr:et")}`)}`,
    );
    expect(push.form).not.toHaveProperty("client_secret");
  });

  it("answers 503 and tells onError when the push is refused, without falling back", async () => {
    issuer.settings.parFailure = { status: 400, error: "invalid_scope" };
    const { response } = await login(client({ pushedAuthorization: true }));
    expect(response.status).toBe(503);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(errors.map((e) => [e.code, e.status])).toEqual([["pushed_authorization_failed", 400]]);
    expect(errors[0]?.message).toContain("invalid_scope");
  });

  it("tries once: a push isn't retried", async () => {
    issuer.settings.parFailure = { status: 503, error: "temporarily_unavailable" };
    const { response } = await login(client({ pushedAuthorization: true }));
    expect(response.status).toBe(503);
    expect(lastPush().count).toBe(1);
  });

  it("answers 503 when the auth server doesn't advertise the endpoint", async () => {
    await useIssuer({ pushedAuthorization: false });
    const { response } = await login(client({ pushedAuthorization: true }));
    expect(response.status).toBe(503);
    expect(response.headers.get("location")).toBeNull();
    expect(errors.map((e) => e.code)).toEqual(["pushed_authorization_failed"]);
    expect(lastPush().count).toBe(0);
  });
});

describe('pushedAuthorization: "auto"', () => {
  it("pushes when discovery advertises the endpoint", async () => {
    const { authorize } = await login(client({ pushedAuthorization: "auto" }));
    expect(authorize?.searchParams.has("request_uri")).toBe(true);
    expect(lastPush().count).toBe(1);
  });

  it("signs in the ordinary way when it doesn't", async () => {
    await useIssuer({ pushedAuthorization: false });
    const { authorize } = await login(client({ pushedAuthorization: "auto" }));
    expect(authorize?.searchParams.get("response_type")).toBe("code");
    expect(authorize?.searchParams.has("request_uri")).toBe(false);
    expect(lastPush().count).toBe(0);
    expect(errors).toEqual([]);
  });

  it("still answers 503 when an advertised push fails", async () => {
    issuer.settings.parFailure = { status: 500, error: "server_error" };
    const { response } = await login(client({ pushedAuthorization: "auto" }));
    expect(response.status).toBe(503);
    expect(response.headers.get("location")).toBeNull();
  });
});

describe("pushedAuthorization: false, the default", () => {
  it("never pushes, even when the endpoint is advertised", async () => {
    const { authorize } = await login(client());
    expect(authorize?.searchParams.get("response_type")).toBe("code");
    expect(authorize?.searchParams.has("request_uri")).toBe(false);
    expect(lastPush().count).toBe(0);
  });

  it("refuses a value that isn't true, false or auto", () => {
    const auth = client({ pushedAuthorization: "always" as unknown as boolean });
    expect(() => auth.config()).toThrow(/pushedAuthorization must be true, false or "auto"/);
  });
});
