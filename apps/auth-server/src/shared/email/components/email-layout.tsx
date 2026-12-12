import type { ReactNode } from "react";
import {
  Body,
  Button,
  Column,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Img,
  Link,
  Preview,
  Row,
  Section,
  Text,
} from "react-email";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import en from "@/shared/i18n/dictionaries/en.json";
import { plural } from "@/shared/i18n/format";
import { LOCALE_INFO, type Locale } from "@/shared/i18n/locales";

// Email clients ignore stylesheets and CSS variables, so every style is inline, in hex: nuvui's
// default light theme (Tailwind's palette), the colours of the sign-in pages.
const color = {
  background: "#f3f4f6", // gray-100
  surface: "#ffffff",
  foreground: "#030712", // gray-950
  muted: "#4a5565", // gray-600
  subtle: "#6a7282", // gray-500
  border: "#e5e7eb", // gray-200
  primary: "#155dfc", // blue-600
  primaryForeground: "#ffffff",
};

const font =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

/**
 * Who the email is from (APP_NAME, and LOGO_URL when it's set), and the language it's written
 * in: the person's (shared/i18n), English by default.
 */
export type Brand = {
  appName: string;
  logoUrl?: string | undefined;
  locale?: Locale | undefined;
};

/** The emails' words in one language: the dictionary's `emails`. English by default. */
export type EmailWords = Dictionary["emails"];

export const ENGLISH_EMAIL_WORDS: EmailWords = en.emails;

/** "1 minute", "15 minutes", in the email's language. */
export function minutes(value: number, locale: Locale, words: EmailWords): string {
  return plural(locale, value, words.layout.minutes);
}

/**
 * Gmail and Outlook don't show SVG images, so an SVG logo is left out and the name stands
 * alone, as it does when there's no logo.
 */
function emailLogo(logoUrl: string | undefined): string | undefined {
  if (!logoUrl) return undefined;
  return new URL(logoUrl).pathname.toLowerCase().endsWith(".svg") ? undefined : logoUrl;
}

/** The logo and the name, side by side in a table row, the one layout every mail app centres. */
function EmailHeader({ appName, logoUrl }: Brand) {
  const logo = emailLogo(logoUrl);
  const name = (
    <span style={{ fontSize: 16, lineHeight: "24px", fontWeight: 600, color: color.foreground }}>
      {appName}
    </span>
  );
  return (
    <Section data-skip-in-text="true" style={{ padding: "0 4px 20px" }}>
      {logo ? (
        <Row>
          <Column style={{ width: 40, verticalAlign: "middle" }}>
            <Img src={logo} alt="" width={32} height={32} style={{ display: "block" }} />
          </Column>
          <Column style={{ verticalAlign: "middle" }}>{name}</Column>
        </Row>
      ) : (
        name
      )}
    </Section>
  );
}

/**
 * Every email: the inbox preview line, the logo and name, then a card with the heading and the
 * content. Under the card, the address to paste when the button doesn't work (`fallbackUrl`,
 * the action's address), and the name again as the sign-off. The plain-text part starts at the
 * heading and leaves out the header and that address, which its link already is.
 */
export function EmailLayout({
  appName,
  logoUrl,
  preview,
  heading,
  fallbackUrl,
  children,
  locale = "en",
  words = ENGLISH_EMAIL_WORDS,
}: Brand & {
  preview: string;
  heading: string;
  fallbackUrl?: string | undefined;
  children: ReactNode;
  words?: EmailWords | undefined;
}) {
  return (
    <Html lang={locale} dir={LOCALE_INFO[locale].dir}>
      <Head />
      <Preview>{preview}</Preview>
      {/* React Email's Body says lang="en" unless told otherwise. */}
      <Body
        lang={locale}
        dir={LOCALE_INFO[locale].dir}
        style={{ margin: 0, backgroundColor: color.background, fontFamily: font }}
      >
        <Container style={{ maxWidth: 560, padding: "40px 16px" }}>
          <EmailHeader appName={appName} logoUrl={logoUrl} />
          <Section
            style={{
              backgroundColor: color.surface,
              border: `1px solid ${color.border}`,
              borderRadius: 12,
              padding: "36px 32px 20px",
            }}
          >
            <Heading
              as="h1"
              style={{
                margin: "0 0 12px",
                fontSize: 22,
                lineHeight: "30px",
                fontWeight: 600,
                color: color.foreground,
              }}
            >
              {heading}
            </Heading>
            {children}
          </Section>
          <Section style={{ padding: "20px 4px 0" }}>
            {fallbackUrl ? (
              <Text
                data-skip-in-text="true"
                style={{
                  margin: "0 0 12px",
                  fontSize: 12,
                  lineHeight: "18px",
                  color: color.subtle,
                }}
              >
                {words.layout.buttonNotWorking}{" "}
                <Link
                  href={fallbackUrl}
                  style={{
                    color: color.subtle,
                    textDecoration: "none",
                    wordBreak: "break-all",
                  }}
                >
                  {fallbackUrl}
                </Link>
              </Text>
            ) : null}
            <Text style={{ margin: 0, fontSize: 12, lineHeight: "18px", color: color.subtle }}>
              {appName}
            </Text>
          </Section>
        </Container>
      </Body>
    </Html>
  );
}

/** A paragraph of the email's body. */
export function EmailText({ children }: { children: ReactNode }) {
  return (
    <Text style={{ margin: "0 0 16px", fontSize: 15, lineHeight: "24px", color: color.foreground }}>
      {children}
    </Text>
  );
}

/** The small print under the action: how long the link works, what to do if it wasn't you. */
export function EmailNote({ children }: { children: ReactNode }) {
  return (
    <Text style={{ margin: "0 0 16px", fontSize: 13, lineHeight: "20px", color: color.muted }}>
      {children}
    </Text>
  );
}

/**
 * The one thing to do, as a button. Pass the same address to `EmailLayout`'s `fallbackUrl` for
 * the copy under the card. The plain-text part keeps the label and address ("Sign in https://…").
 */
export function EmailAction({ href, children }: { href: string; children: string }) {
  return (
    <>
      <Section style={{ margin: "8px 0 24px" }}>
        <Button
          href={href}
          style={{
            backgroundColor: color.primary,
            color: color.primaryForeground,
            borderRadius: 8,
            padding: "12px 24px",
            fontSize: 15,
            lineHeight: "20px",
            fontWeight: 600,
            textDecoration: "none",
          }}
        >
          {children}
        </Button>
      </Section>
      <Hr
        data-skip-in-text="true"
        style={{ borderTop: `1px solid ${color.border}`, margin: "0 0 16px" }}
      />
    </>
  );
}
