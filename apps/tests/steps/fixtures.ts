import type { BrowserContext, Download, Page } from "@playwright/test";
import { test as base, createBdd } from "playwright-bdd";
import type { TwoFactor } from "../support/authenticator";
import { AUTH_URL } from "../support/env";
import { Mailbox } from "../support/mailbox";
import { type Person, randomIp } from "../support/people";

/** What a scenario's steps share: who it's about, and what they've been handed so far. */
export type World = {
  /** The person the scenario is about, "I" in the steps. */
  person?: Person;
  /** The last emailed link the scenario was given. */
  link?: string;
  oldPassword?: string;
  otherDevice?: Page;
  twoFactor?: TwoFactor;
  usedBackupCode?: string;
  client?: { name: string; redirectUri: string; clientId: string; secret: string };
  /** An MCP client's part: what it was told, found, and got (mcp.steps.ts). */
  mcp?: {
    status: number;
    challenge: string;
    endpoints?: { authorize: string; token: string; register: string };
    accessToken?: string;
    toolResult?: unknown;
  };
  /** A service's part on the management API: its token, and the request it filed. */
  management?: { token: string; requestId?: string | undefined };
  /** Someone an admin manages in the scenario ("they"), and their own browser. */
  someone?: Person;
  theirDevice?: Page;
  /** A service an admin made on the clients screen, and the API and scope it was given. */
  service?: { name: string; clientId: string; secret: string; api: string; scope: string };
  /** The origin an admin added on the trusted origins screen. */
  origin?: string;
  /** Every page the browser showed, in order, for a scenario about where it went. */
  shown?: string[];
  /** The file the last download gave. */
  download?: Download;
  /** An organization's directory sync token, and the SCIM ids of the people its directory made. */
  directoryToken?: string;
  directoryUsers?: Record<string, string>;
};

type Fixtures = {
  world: World;
  mailbox: Mailbox;
  /** Opens another browser, as another device: cookies and an address of its own. */
  newDevice: () => Promise<Page>;
};

export const test = base.extend<Fixtures>({
  // Each scenario's browser comes from an address of its own (see randomIp).
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads a fixture's dependencies from this pattern, and this one has none.
  extraHTTPHeaders: async ({}, use) => {
    await use({ "x-forwarded-for": randomIp() });
  },
  // biome-ignore lint/correctness/noEmptyPattern: as above.
  world: async ({}, use) => {
    await use({});
  },
  // biome-ignore lint/correctness/noEmptyPattern: as above.
  mailbox: async ({}, use) => {
    await use(new Mailbox());
  },
  newDevice: async ({ browser }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async () => {
      const context = await browser.newContext({
        baseURL: AUTH_URL,
        extraHTTPHeaders: { "x-forwarded-for": randomIp() },
      });
      contexts.push(context);
      return context.newPage();
    });
    for (const context of contexts) await context.close();
  },
});

export const { Given, When, Then } = createBdd(test);

export function me(world: World): Person {
  if (!world.person) throw new Error("No person yet: start the scenario with a Given about me.");
  return world.person;
}
