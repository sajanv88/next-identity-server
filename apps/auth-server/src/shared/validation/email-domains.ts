// Email domains a company claims: an organization's, an SSO provider's. One set of rules for the
// admin screens and the organization API.

/** How many email domains one organization (or SSO provider) may claim. */
export const MAX_ORGANIZATION_DOMAINS = 10;

/** Free mail: anyone can have an address there, so no company can sign it in. */
const PUBLIC_MAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "ymail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "gmx.com",
  "gmx.de",
  "gmx.net",
  "web.de",
  "yandex.com",
  "yandex.ru",
  "mail.ru",
  "zoho.com",
  "fastmail.com",
  "hey.com",
  "qq.com",
  "163.com",
]);

const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** The domains typed into the textarea: separated by spaces, commas or lines, lowercased. */
export function domainList(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\s,]+/)
        .map((item) => item.trim().toLowerCase().replace(/^@/, ""))
        .filter((item) => item !== ""),
    ),
  ];
}

/** Written as it appears after the @, lowercased: `example.com`. */
export function isEmailDomain(domain: string): boolean {
  return HOSTNAME.test(domain);
}

/** A free mail service: anyone can have an address there, so no company can claim it. */
export function isPublicMailDomain(domain: string): boolean {
  return PUBLIC_MAIL_DOMAINS.has(domain);
}
