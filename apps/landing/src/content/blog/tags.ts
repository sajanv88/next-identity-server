/** What a post can be about. A post names one to three by their keys; the first is its kicker. */
export const TAGS = {
  announcements: "Announcements",
  releases: "Release notes",
  "self-hosting": "Self-hosting",
  sso: "Single sign-on",
  organizations: "Organizations",
  webhooks: "Webhooks",
  mcp: "MCP and AI agents",
  oauth: "OAuth",
  tutorials: "Tutorials",
  sdks: "SDKs",
  security: "Security",
} as const;

export type TagKey = keyof typeof TAGS;

export const TAG_KEYS = Object.keys(TAGS) as [TagKey, ...TagKey[]];
