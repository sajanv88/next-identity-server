import { ImageResponse } from "next/og";
import { OG_COLORS as COLORS, OG_BACKGROUND, OgBrand, ogFonts } from "@/components/og/og";
import { OG_IMAGE } from "@/content/site";

// The picture a link to the site shows when it's shared, drawn once at build. It's the home
// page's hero: the claim, and the ID token that proves it.

export const dynamic = "force-static";

const CLAIMS: { name: string; value: string; marker?: number }[] = [
  { name: "iss", value: '"https://auth.example.com"' },
  { name: "email", value: '"ada@acme.com"' },
  { name: "sso_org", value: '"6f1c2d3e-4b5a-…"', marker: 1 },
  { name: "auth_methods", value: '["fed", "mfa"]', marker: 2 },
  { name: "sid", value: '"8f3a91c0-2b6d-…"', marker: 3 },
];

const NOTES = [
  "Acme's own SAML or OIDC sign-in",
  "Acme's MFA counts",
  "Signed out of every app at once",
];

const STANDARDS = ["OIDC", "SAML 2.0", "SCIM 2.0", "Passkeys", "MCP"];

function Marker({ n }: { n: number }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: 26,
        height: 26,
        borderRadius: 999,
        backgroundColor: COLORS.primary,
        color: COLORS.primaryForeground,
        fontSize: 15,
        fontWeight: 700,
      }}
    >
      {n}
    </div>
  );
}

export async function GET() {
  const words = [
    "Enterprise SSO on infrastructure you own",
    "Open-source, self-hosted identity: company SSO, SCIM, MFA and passkeys, audit logs and sign-in for AI agents.",
    ...STANDARDS,
    ...NOTES,
    "0123456789",
  ].join("");
  const code = ["id_token", "RS256 · /jwks", ...CLAIMS.map((c) => `"${c.name}": ${c.value}`)].join(
    "",
  );
  const fonts = await ogFonts(words, code);

  return new ImageResponse(
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 44,
        width: "100%",
        height: "100%",
        padding: "56px 56px 56px 72px",
        ...OG_BACKGROUND,
      }}
    >
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          width: 560,
          height: "100%",
        }}
      >
        <OgBrand />
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              fontFamily: "Display, sans-serif",
              fontSize: 72,
              fontWeight: 600,
              lineHeight: 1.0,
              letterSpacing: "-0.03em",
            }}
          >
            <span>Enterprise SSO</span>
            <span>on infrastructure</span>
            <span>you own</span>
          </div>
          <div
            style={{
              display: "flex",
              fontSize: 24,
              color: COLORS.mutedForeground,
              lineHeight: 1.4,
            }}
          >
            Open-source, self-hosted identity: company SSO, SCIM, MFA and passkeys, audit logs and
            sign-in for AI agents.
          </div>
        </div>
        <div style={{ display: "flex", gap: 10 }}>
          {STANDARDS.map((item) => (
            <div
              key={item}
              style={{
                display: "flex",
                padding: "6px 14px",
                border: `1px solid ${COLORS.border}`,
                borderRadius: 999,
                backgroundColor: COLORS.surface,
                color: COLORS.mutedForeground,
                fontSize: 19,
              }}
            >
              {item}
            </div>
          ))}
        </div>
      </div>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          width: 500,
          border: `1px solid ${COLORS.border}`,
          borderRadius: 18,
          backgroundColor: COLORS.surface,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            padding: "14px 22px",
            borderBottom: `1px solid ${COLORS.border}`,
            backgroundColor: COLORS.muted,
            fontFamily: "Code, monospace",
            fontSize: 17,
          }}
        >
          <span style={{ fontWeight: 700 }}>id_token</span>
          <span style={{ color: COLORS.mutedForeground }}>RS256 · /jwks</span>
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            padding: "14px 0",
            fontFamily: "Code, monospace",
            fontSize: 19,
          }}
        >
          {CLAIMS.map((claim) => (
            <div
              key={claim.name}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "6px 18px 6px 20px",
                borderLeft: `3px solid ${claim.marker ? COLORS.primary : "transparent"}`,
                backgroundColor: claim.marker ? "rgba(96, 165, 250, 0.12)" : "transparent",
              }}
            >
              <div style={{ display: "flex" }}>
                <span style={{ color: COLORS.primary }}>"{claim.name}"</span>
                <span>: {claim.value}</span>
              </div>
              {claim.marker ? <Marker n={claim.marker} /> : null}
            </div>
          ))}
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 12,
            padding: "18px 22px 22px",
            borderTop: `1px solid ${COLORS.border}`,
          }}
        >
          {NOTES.map((note, index) => (
            <div
              key={note}
              style={{ display: "flex", alignItems: "center", gap: 12, fontSize: 20 }}
            >
              <Marker n={index + 1} />
              {note}
            </div>
          ))}
        </div>
      </div>
    </div>,
    { width: OG_IMAGE.width, height: OG_IMAGE.height, fonts },
  );
}
