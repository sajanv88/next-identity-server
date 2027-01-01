import "@nuvui/react/styles.css";
import "@nuvui/react/themes/ink.css";
import "@nuvui/react/themes/ledger.css";
import "@nuvui/react/themes/meadow.css";
import "@nuvui/react/themes/ember.css";
import "@nuvui/react/themes/high-contrast.css";
import "@nuvui/backgrounds/styles.css";
import "@nuvui/chat/styles.css";
import "@nuvui/table/styles.css";
import "@/styles/globals.scss";

import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans, IBM_Plex_Sans_Condensed } from "next/font/google";
import type { ReactNode } from "react";
import { APPLY_STORED_APPEARANCE, DEFAULT_PRESET } from "@/components/appearance-menu/appearance";
import { OG_IMAGE, PRODUCT_NAME, SITE_DESCRIPTION, SITE_URL } from "@/content/site";
import { WebVitalsReporter } from "@/telemetry/web-vitals-reporter";

const description = SITE_DESCRIPTION;

// IBM Plex: the condensed cut for headlines, the sans for text, the mono for tokens and specs.
// Downloaded at build and served from the site, so nothing is fetched from Google.
const display = IBM_Plex_Sans_Condensed({
  subsets: ["latin"],
  weight: ["500", "600"],
  variable: "--app-font-display",
  display: "swap",
});
const sans = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--app-font-sans",
  display: "swap",
});
const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--app-font-mono",
  display: "swap",
});

const keywords = [
  "self-hosted identity provider",
  "enterprise SSO",
  "SCIM provisioning",
  "OpenID Connect",
  "OAuth 2.0",
  "identity server",
  "self-hosted",
  "single sign-on",
  "SSO",
  "SAML",
  "organizations",
  "multi-tenant",
  "B2B",
  "two-factor authentication",
  "MCP",
  "Model Context Protocol",
  "MCP authorization",
  "AI agents",
  "token exchange",
  "Dynamic Client Registration",
  "Better Auth",
  "nextidp",
  "ASP.NET Core",
  "Go",
  "FastAPI",
  "Next.js",
  "Docker",
  "Helm",
];

// Sites that show a link's preview need absolute URLs (SITE_URL).
const ogImage = {
  url: OG_IMAGE.path,
  width: OG_IMAGE.width,
  height: OG_IMAGE.height,
  alt: OG_IMAGE.alt,
};

export const metadata: Metadata = {
  metadataBase: new URL(`${SITE_URL}/`),
  title: `${PRODUCT_NAME}: self-hosted SSO and OpenID Connect`,
  description,
  keywords,
  alternates: { canonical: "./" },
  openGraph: {
    title: `${PRODUCT_NAME}: enterprise SSO on infrastructure you own`,
    description,
    type: "website",
    url: "./",
    locale: "en_US",
    siteName: PRODUCT_NAME,
    images: [ogImage],
  },
  twitter: {
    card: "summary_large_image",
    title: `${PRODUCT_NAME}: enterprise SSO on infrastructure you own`,
    description,
    images: [ogImage],
  },
};

export const viewport: Viewport = {
  colorScheme: "light dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // The stored appearance is put on <html> before React hydrates, hence the warning's off.
    <html
      lang="en"
      data-theme="system"
      data-preset={DEFAULT_PRESET}
      className={`${display.variable} ${sans.variable} ${mono.variable}`}
      suppressHydrationWarning
    >
      <head>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: a constant written in this repo, not input. */}
        <script dangerouslySetInnerHTML={{ __html: APPLY_STORED_APPEARANCE }} />
      </head>
      <body>
        {children}
        <WebVitalsReporter />
      </body>
    </html>
  );
}
