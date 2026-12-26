import { type APIRequestContext, expect, request } from "@playwright/test";
import { removeOrganizationAt } from "./database";
import { AUTH_URL, DIRECTORY_READY } from "./env";
import { randomIp } from "./people";

// The platform's part on the organization API, played by the seed's operator console once an
// admin makes it the platform. Organizations are the platform's, under its own ids, so each
// company has a fixed one here. Shared by 16-organizations.feature and 20-directory-sync.feature.

export const COMPANIES = {
  Initech: { id: "0e2e0000-0000-4000-8000-00000000000a", domain: "initech.test" },
  Hooli: { id: "0e2e0000-0000-4000-8000-00000000000b", domain: "hooli.test" },
  Umbrella: { id: "0e2e0000-0000-4000-8000-00000000000c", domain: "umbrella.test" },
} as const;
const PEOPLE = {
  Ian: "ian@initech.test",
  Gavin: "gavin@hooli.test",
  Alice: "alice@umbrella.test",
} as const;
export const MANAGEMENT = `${AUTH_URL}/api/auth/management`;

type Company = keyof typeof COMPANIES;

export function companyOf(name: string) {
  const company = COMPANIES[name as Company];
  if (!company) throw new Error(`No company called ${name} here.`);
  return company;
}

export function emailOf(name: string): string {
  const email = PEOPLE[name as keyof typeof PEOPLE];
  if (!email) throw new Error(`No one called ${name} here.`);
  return email;
}

/** The platform's own token for the organization API, through client credentials. */
async function platform(): Promise<APIRequestContext> {
  const id = process.env.EXAMPLE_MANAGEMENT_CLIENT_ID ?? "";
  const secret = process.env.EXAMPLE_MANAGEMENT_CLIENT_SECRET ?? "";
  const api = await request.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  try {
    const response = await api.post(`${AUTH_URL}/api/auth/oauth2/token`, {
      headers: { authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}` },
      form: {
        grant_type: "client_credentials",
        resource: MANAGEMENT,
        // With directory sync on, its scope too: a setup link offers directory sync only then.
        scope: [
          "organizations:manage organizations:accounts",
          ...(DIRECTORY_READY ? ["organizations:directory"] : []),
        ].join(" "),
      },
    });
    expect(response.status(), `platform token: ${await response.text()}`).toBe(200);
    const { access_token: token } = (await response.json()) as { access_token: string };
    return request.newContext({
      extraHTTPHeaders: {
        authorization: `Bearer ${token}`,
        "x-forwarded-for": randomIp(),
        "x-acting-user": "e2e-platform-admin",
      },
    });
  } finally {
    await api.dispose();
  }
}

export type OrganizationView = {
  id: string;
  name: string;
  requireTwoFactor: boolean;
  domains: { domain: string; verified: boolean; record: { name: string; value: string } }[];
};

export async function callPlatform(
  method: "GET" | "POST",
  path: string,
  data?: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const api = await platform();
  try {
    const response = await api.fetch(`${MANAGEMENT}/organizations${path}`, {
      method,
      ...(data ? { data } : {}),
    });
    return { status: response.status(), body: (await response.json()) as Record<string, unknown> };
  } finally {
    await api.dispose();
  }
}

export async function createOrganization(name: string): Promise<void> {
  const { id, domain } = companyOf(name);
  await removeOrganizationAt(domain, id);
  const made = await callPlatform("POST", "", { id, name, domains: [domain] });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
}

export async function readOrganization(name: string): Promise<OrganizationView> {
  const read = await callPlatform("GET", `/${companyOf(name).id}`);
  expect(read.status, JSON.stringify(read.body)).toBe(200);
  return read.body.organization as OrganizationView;
}
