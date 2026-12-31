import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { createEmailLink, type Executor, findEmailLink } from "@repo/db";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { LOGIN_PATH } from "./constants";

// The links in emails are long: Better Auth's address carries its token and where to go after,
// which inside an app's sign-in is the whole authorization request, twice. The email gets
// /api/auth/l/<id> instead, and that redirects to the address, kept on the server.

export const EMAIL_LINK_PATH = "/l";

/** How long a link keeps working after its token expires, so a late click still lands on a page
 * that says the link expired, inside the app's sign-in. */
const KEPT_AFTER_SECONDS = 24 * 60 * 60;

const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

// The id is the only key: the row holds its hash and the address sealed with a key made from it,
// so the database alone can't open the address and its token, which Better Auth keeps hashed.
function keyHash(id: string): string {
  return createHash("sha256").update(id).digest("base64url");
}

function sealingKey(id: string): Buffer {
  return Buffer.from(hkdfSync("sha256", id, "next-identity email link", "", 32));
}

function seal(id: string, address: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sealingKey(id), iv);
  const sealed = Buffer.concat([cipher.update(address, "utf8"), cipher.final()]);
  return Buffer.concat([iv, sealed, cipher.getAuthTag()]).toString("base64url");
}

function open(id: string, value: string): string | undefined {
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length < 29) return undefined;
  try {
    const decipher = createDecipheriv("aes-256-gcm", sealingKey(id), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString(
      "utf8",
    );
  } catch {
    return undefined;
  }
}

export type EmailLinks = {
  /** The short link for `address`, a link of this server whose token lasts `lifetimeSeconds`. */
  shorten(address: string, lifetimeSeconds: number): Promise<string>;
  /** Where a short link goes, while it's kept and only on this server. */
  resolve(id: string): Promise<string | undefined>;
};

export function createEmailLinks(database: Executor, baseUrl: string): EmailLinks {
  const origin = new URL(baseUrl).origin;
  return {
    async shorten(address, lifetimeSeconds) {
      const id = randomBytes(16).toString("base64url");
      await createEmailLink(database, {
        keyHash: keyHash(id),
        value: seal(id, address),
        expiresAt: new Date(Date.now() + (lifetimeSeconds + KEPT_AFTER_SECONDS) * 1000),
      });
      return `${origin}/api/auth${EMAIL_LINK_PATH}/${id}`;
    },
    async resolve(id) {
      if (!ID_PATTERN.test(id)) return undefined;
      const value = await findEmailLink(database, keyHash(id));
      const address = value === undefined ? undefined : open(id, value);
      if (address === undefined || !URL.canParse(address)) return undefined;
      return new URL(address).origin === origin ? address : undefined;
    },
  };
}

/** GET /l/:id: on to the address behind a short link, or the login page once it's gone. */
export function emailLinkPlugin(links: EmailLinks, baseUrl: string): BetterAuthPlugin {
  const fallback = `${new URL(baseUrl).origin}${LOGIN_PATH}`;
  return {
    id: "email-links",
    endpoints: {
      openEmailLink: createAuthEndpoint(
        `${EMAIL_LINK_PATH}/:id`,
        { method: "GET" },
        async (ctx) => {
          const address = await links.resolve(ctx.params.id);
          ctx.setHeader("cache-control", "no-store");
          ctx.setHeader("referrer-policy", "no-referrer");
          throw ctx.redirect(address ?? fallback);
        },
      ),
    },
  };
}
