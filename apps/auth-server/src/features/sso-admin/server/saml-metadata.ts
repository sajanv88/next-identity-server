import "server-only";
import { X509Certificate } from "node:crypto";
import * as samlify from "samlify";

/** What a SAML identity provider's metadata says, as far as signing people in needs. */
export type SamlIdp = {
  entityId: string;
  /** Where sign-in requests go, by HTTP-Redirect: the plugin sends them no other way. */
  ssoUrl: string;
  /** When each signing certificate runs out. */
  certificatesExpire: Date[];
  /** It asks for sign-in requests signed by us (Keycloak, ADFS and Shibboleth do). */
  wantsSignedRequests: boolean;
};

export type SamlMetadataProblem =
  | "metadata-unreadable"
  | "metadata-no-redirect"
  | "metadata-no-certificate";

function pem(base64: string): string {
  const body = base64.replace(/\s+/g, "").replace(/(.{64})/g, "$1\n");
  return `-----BEGIN CERTIFICATE-----\n${body.trim()}\n-----END CERTIFICATE-----`;
}

function asList(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

export function readSamlMetadata(
  xml: string,
): { ok: true; value: SamlIdp } | { ok: false; problem: SamlMetadataProblem } {
  let meta: ReturnType<typeof samlify.IdentityProvider>["entityMeta"];
  try {
    meta = samlify.IdentityProvider({ metadata: xml }).entityMeta;
  } catch {
    return { ok: false, problem: "metadata-unreadable" };
  }
  const entityId = meta.getEntityID();
  if (typeof entityId !== "string" || entityId === "") {
    return { ok: false, problem: "metadata-unreadable" };
  }
  const ssoUrl = meta.getSingleSignOnService("redirect");
  if (typeof ssoUrl !== "string" || !URL.canParse(ssoUrl)) {
    return { ok: false, problem: "metadata-no-redirect" };
  }
  const certificatesExpire: Date[] = [];
  for (const certificate of asList(meta.getX509Certificate("signing"))) {
    try {
      certificatesExpire.push(new Date(new X509Certificate(pem(certificate)).validTo));
    } catch {
      return { ok: false, problem: "metadata-unreadable" };
    }
  }
  if (certificatesExpire.length === 0) return { ok: false, problem: "metadata-no-certificate" };
  return {
    ok: true,
    value: {
      entityId,
      ssoUrl,
      certificatesExpire,
      wantsSignedRequests: meta.isWantAuthnRequestsSigned(),
    },
  };
}

/** How soon before a certificate runs out the admins should hear of it. */
export const CERTIFICATE_WARNING_DAYS = 30;

/** Whether the newest signing certificate has run out, or soon will. */
export function certificateWarning(
  expires: readonly Date[],
  now = new Date(),
): "expired" | "soon" | undefined {
  const latest = Math.max(...expires.map((date) => date.getTime()));
  if (latest <= now.getTime()) return "expired";
  return latest - now.getTime() < CERTIFICATE_WARNING_DAYS * 86_400_000 ? "soon" : undefined;
}
