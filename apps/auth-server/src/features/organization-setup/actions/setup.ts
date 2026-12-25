"use server";

import { db } from "@repo/db";
import type { Route } from "next";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import * as v from "valibot";
import { SSO_PROBLEMS } from "@/features/sso-admin";
import { CAPTCHA_MESSAGE } from "@/shared/auth/auth-errors";
import { captchaToken, withCaptcha } from "@/shared/auth/captcha";
import { callAuth } from "@/shared/auth/server-endpoint";
import { SETUP_PAGE } from "@/shared/auth/setup-links";
import { formPassesTurnstile } from "@/shared/security/turnstile-form";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import type { MadeDirectoryToken } from "@/shared/ui/directory-token/directory-token";
import { parseForm } from "@/shared/validation/field-errors";
import { fieldsOf, text } from "@/shared/validation/form-data";
import {
  AddOidcSchema,
  AddSamlSchema,
  ProviderActionSchema,
  RequireSsoSchema,
} from "../schemas/setup";
import {
  currentPlatform,
  currentSetup,
  endThisSetupSession,
  keepSetupSession,
  setupDeps,
} from "../server/session";
import {
  addProvider,
  checkRecords,
  makeDirectoryToken,
  revokeSetupDirectoryToken,
  type SetupProblem,
  setRequireSso,
  startTest,
  turnOn,
  useLink,
} from "../server/setup";
import type { SetupFormState } from "../types";

// The setup page's actions. No account here: each one checks this browser's setup session (from
// a link the platform gave this organization's admin), which only ever reaches that organization.
// Typed input passes Turnstile, as on the sign-in forms.

const PROBLEMS: Record<SetupProblem, string> = {
  "one-provider": "This organization has its identity provider already.",
  "not-yours": "That provider isn't this organization's. Reload the page.",
  "admins-own":
    "This server's admins turned that provider off. Ask them, or whoever gave you this link, to turn it on.",
  "not-verified": "Prove a domain first: the test signs someone in at one of them.",
  "not-tested": "Sign in through it once first, with Test sign-in.",
  "none-on": "Turn your identity provider on first.",
  unreachable: "The test couldn't start. Check the provider's settings, then try again.",
  "directory-off": "Directory sync isn't available through this setup link.",
  "token-race":
    "Another token was made at the same moment, and it's the one in force. Make a new one to see a token.",
};

const EXPIRED = "This setup session has ended. Ask for a new setup link.";

function problemText(problem: keyof typeof PROBLEMS | keyof typeof SSO_PROBLEMS): string {
  return problem in PROBLEMS
    ? PROBLEMS[problem as SetupProblem]
    : SSO_PROBLEMS[problem as keyof typeof SSO_PROBLEMS];
}

/** Uses the link and starts the setup session in this browser. */
export async function startSetupAction(form: FormData): Promise<void> {
  const session = await traceFlow("setup.start", async () => {
    const used = await useLink(db, text(form, "token"), await currentPlatform());
    return used ? { kind: "started" as const, ...used } : { kind: "used" as const };
  });
  if (session.kind === "started") await keepSetupSession(session.secret, session.expiresAt);
  redirect(SETUP_PAGE as Route);
}

export async function checkRecordsAction(
  previous: SetupFormState,
  _form: FormData,
): Promise<SetupFormState> {
  const attempt = previous.attempt + 1;
  const target = await currentSetup();
  if (!target) return { attempt, formError: EXPIRED };
  const { missing } = await traceFlow("setup.domains_check", () =>
    checkRecords(setupDeps(), target),
  );
  if (missing.length === 0) redirect(`${SETUP_PAGE}?done=proven` as Route);
  refresh();
  return {
    attempt,
    notice: `No matching record yet for ${missing.join(", ")}. DNS changes can take a while to show; check again later.`,
  };
}

export async function addProviderAction(
  previous: SetupFormState,
  form: FormData,
): Promise<SetupFormState> {
  const attempt = previous.attempt + 1;
  const target = await currentSetup();
  if (!target) return { attempt, formError: EXPIRED };
  const fields = fieldsOf(form);
  const parsed =
    fields.protocol === "saml"
      ? parseForm(AddSamlSchema, fields)
      : parseForm(AddOidcSchema, fields);
  if (!parsed.ok) return { attempt, errors: parsed.errors };
  if (!(await formPassesTurnstile(form))) return { attempt, formError: CAPTCHA_MESSAGE };
  const result = await traceFlow("setup.provider_add", () =>
    addProvider(setupDeps(), target, parsed.value),
  );
  if (!result.ok) return { attempt, formError: problemText(result.problem) };
  redirect(`${SETUP_PAGE}?done=added` as Route);
}

/** A test sign-in through a provider that isn't on yet: the browser goes to the IdP. */
export async function testProviderAction(
  previous: SetupFormState,
  form: FormData,
): Promise<SetupFormState> {
  const attempt = previous.attempt + 1;
  const target = await currentSetup();
  if (!target) return { attempt, formError: EXPIRED };
  const parsed = v.safeParse(ProviderActionSchema, { providerId: text(form, "providerId") });
  if (!parsed.success) return { attempt, formError: problemText("not-yours") };
  const result = await traceFlow("setup.provider_test", () =>
    startTest(
      setupDeps(),
      target,
      withCaptcha(callAuth, captchaToken(form)),
      parsed.output.providerId,
    ),
  );
  return result.ok
    ? { attempt, leavingFor: result.url }
    : { attempt, formError: problemText(result.problem) };
}

export async function turnOnAction(
  previous: SetupFormState,
  form: FormData,
): Promise<SetupFormState> {
  const attempt = previous.attempt + 1;
  const target = await currentSetup();
  if (!target) return { attempt, formError: EXPIRED };
  const parsed = v.safeParse(ProviderActionSchema, { providerId: text(form, "providerId") });
  if (!parsed.success) return { attempt, formError: problemText("not-yours") };
  const result = await traceFlow("setup.provider_on", () =>
    turnOn(setupDeps(), target, parsed.output.providerId),
  );
  if (!result.ok) return { attempt, formError: problemText(result.problem) };
  redirect(`${SETUP_PAGE}?done=on` as Route);
}

export async function requireSsoAction(
  previous: SetupFormState,
  form: FormData,
): Promise<SetupFormState> {
  const attempt = previous.attempt + 1;
  const target = await currentSetup();
  if (!target) return { attempt, formError: EXPIRED };
  const parsed = v.parse(RequireSsoSchema, { requireSso: text(form, "requireSso") });
  const result = await traceFlow("setup.require_sso", () =>
    setRequireSso(setupDeps(), target, parsed.requireSso),
  );
  if (!result.ok) return { attempt, formError: problemText(result.problem) };
  refresh();
  return { attempt, done: true };
}

/** Ends the setup session: the link's work is done. */
export async function finishSetupAction(): Promise<void> {
  await endThisSetupSession();
  redirect(`${SETUP_PAGE}?finished=1` as Route);
}

/** Its directory sync token, shown once in the dialog. No typed input, so no Turnstile. */
export async function makeDirectoryTokenAction(): Promise<MadeDirectoryToken> {
  const target = await currentSetup();
  if (!target) return { ok: false, problem: EXPIRED };
  const result = await traceFlow("setup.scim_token_create", () =>
    makeDirectoryToken(setupDeps(), target),
  );
  if (!result.ok) return { ok: false, problem: problemText(result.problem) };
  refresh();
  return { ok: true, token: result.token, expiresAt: result.expiresAt.toISOString() };
}

export async function revokeDirectoryTokenAction(): Promise<{ ok: boolean }> {
  const target = await currentSetup();
  if (!target) return { ok: false };
  const result = await traceFlow("setup.scim_token_revoke", () =>
    revokeSetupDirectoryToken(setupDeps(), target),
  );
  refresh();
  return { ok: result.ok };
}
