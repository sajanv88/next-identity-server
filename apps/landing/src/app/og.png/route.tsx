import { ImageResponse } from "next/og";
import type { ReactNode } from "react";
import { OG_IMAGE, PRODUCT_NAME } from "@/content/site";

// The picture a link to the site shows when it's shared, drawn once at build into out/og.png.
// A route named og.png rather than an opengraph-image file: the export writes that one without
// an extension, and GitHub Pages picks a file's content type by its extension.
// ImageResponse draws with Satori: no CSS variables and no stylesheets, so the colors are
// nuvui's dark theme written out, and the icons are drawn here.

export const dynamic = "force-static";

const COLORS = {
  background: "#030712",
  surface: "#0b1220",
  border: "#1f2937",
  foreground: "#f9fafb",
  muted: "#9ca3af",
  primary: "#60a5fa",
};

const stroke = {
  fill: "none",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

const ICONS: Record<string, ReactNode> = {
  building: (
    <>
      <path d="M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16" />
      <path d="M16 9h2a2 2 0 0 1 2 2v10M3 21h18M8 7h4M8 11h4M8 15h4" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6" />
    </>
  ),
  bot: (
    <>
      <rect x="4" y="8" width="16" height="12" rx="3" />
      <path d="M12 8V4M9 13v1.5M15 13v1.5M2 13v3M22 13v3" />
    </>
  ),
  shield: (
    <>
      <path d="M12 2.5 4.5 5.5v6c0 5 3.2 8.7 7.5 10 4.3-1.3 7.5-5 7.5-10v-6L12 2.5Z" />
      <path d="m8.5 12 2.5 2.5 4.5-5" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="15" r="4.5" />
      <path d="m11.2 11.8 9.3-9.3M17 6l3 3M14.5 8.5l2.5 2.5" />
    </>
  ),
  code: <path d="m8 7-5 5 5 5M16 7l5 5-5 5M13.5 4l-3 16" />,
};

const FEATURES = [
  { icon: "building", color: "#60a5fa", title: "Company SSO", text: "SAML and OIDC" },
  { icon: "users", color: "#a78bfa", title: "Organizations", text: "From one setup link" },
  { icon: "bot", color: "#34d399", title: "AI agents", text: "MCP and its tokens" },
  { icon: "shield", color: "#fbbf24", title: "Two-factor", text: "Required per company" },
  { icon: "key", color: "#f472b6", title: "OpenID Connect", text: "PKCE, PAR, consent" },
  { icon: "code", color: "#22d3ee", title: "SDKs", text: "Node.js, Python, .NET, Go" },
] as const;

const FOOTNOTE = ["Open source, MIT", "Docker image", "Helm chart"];

function Tile({ icon, color, title, text }: (typeof FEATURES)[number]) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 12,
        width: 242,
        padding: "18px 20px",
        border: `1px solid ${COLORS.border}`,
        borderRadius: 18,
        backgroundColor: COLORS.surface,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: 42,
          height: 42,
          borderRadius: 12,
          backgroundColor: `${color}26`,
        }}
      >
        <svg
          width="24"
          height="24"
          viewBox="0 0 24 24"
          stroke={color}
          aria-hidden="true"
          {...stroke}
        >
          {ICONS[icon]}
        </svg>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span style={{ fontSize: 22, fontWeight: 700 }}>{title}</span>
        <span style={{ fontSize: 17, color: COLORS.muted }}>{text}</span>
      </div>
    </div>
  );
}

export function GET() {
  return new ImageResponse(
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 40,
        width: "100%",
        height: "100%",
        padding: "56px 48px 56px 72px",
        backgroundColor: COLORS.background,
        backgroundImage:
          "radial-gradient(circle at 92% 8%, rgba(96, 165, 250, 0.32), transparent 42%), radial-gradient(circle at 4% 100%, rgba(167, 139, 250, 0.28), transparent 48%)",
        color: COLORS.foreground,
        fontFamily: "sans-serif",
      }}
    >
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          width: 540,
          height: "100%",
        }}
      >
        <div
          style={{ display: "flex", alignItems: "center", gap: 16, fontSize: 30, fontWeight: 600 }}
        >
          <svg width="42" height="42" viewBox="0 0 32 32" fill="none" aria-hidden="true">
            <path
              d="M16 2.5 4.5 7v8.2c0 7 4.9 12.6 11.5 14.3 6.6-1.7 11.5-7.3 11.5-14.3V7L16 2.5Z"
              fill={COLORS.primary}
            />
            <path
              d="m10.5 16 3.8 3.8 7.2-7.6"
              stroke={COLORS.background}
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {PRODUCT_NAME}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              alignSelf: "flex-start",
              gap: 12,
              padding: "6px 18px 6px 6px",
              border: `1px solid ${COLORS.primary}`,
              borderRadius: 999,
              backgroundColor: COLORS.surface,
              fontSize: 21,
            }}
          >
            <span
              style={{
                display: "flex",
                padding: "4px 12px",
                borderRadius: 999,
                backgroundColor: COLORS.primary,
                color: COLORS.background,
                fontSize: 17,
                fontWeight: 700,
              }}
            >
              New
            </span>
            Organizations and company sign-in
          </div>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              fontSize: 58,
              fontWeight: 700,
              lineHeight: 1.04,
              letterSpacing: "-0.03em",
            }}
          >
            <span>The identity server</span>
            <span>you run yourself</span>
          </div>
          <div style={{ display: "flex", fontSize: 24, color: COLORS.muted, lineHeight: 1.4 }}>
            Self-hosted OpenID Connect for your apps, your APIs, your customers' companies and the
            AI agents that call them.
          </div>
        </div>
        <div style={{ display: "flex", gap: 22, fontSize: 20, color: COLORS.muted }}>
          {FOOTNOTE.map((item, index) => (
            <div key={item} style={{ display: "flex", alignItems: "center", gap: 22 }}>
              {index > 0 ? <span style={{ color: COLORS.border }}>|</span> : null}
              <span>{item}</span>
            </div>
          ))}
        </div>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 16, width: 500 }}>
        {FEATURES.map((feature) => (
          <Tile key={feature.title} {...feature} />
        ))}
      </div>
    </div>,
    { width: OG_IMAGE.width, height: OG_IMAGE.height },
  );
}
