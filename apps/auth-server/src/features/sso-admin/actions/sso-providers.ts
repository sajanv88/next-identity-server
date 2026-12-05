"use server";

import { db } from "@repo/db";
import { refresh } from "next/cache";
import { CAPTCHA_MESSAGE } from "@/shared/auth/auth-errors";
import { callAuth } from "@/shared/auth/server-endpoint";
import { requireAdmin } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import { formPassesTurnstile } from "@/shared/security/turnstile-form";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { parseForm } from "@/shared/validation/field-errors";
import { fieldsOf, text } from "@/shared/validation/form-data";
import {
  AddOidcProviderSchema,
  DeleteProviderSchema,
  ProviderDomainsSchema,
  ProviderRefSchema,
  ProviderSecretSchema,
  ProviderSettingsSchema,
} from "../schemas/sso-provider";
import {
  addOidcProvider,
  deleteProvider,
  rotateProviderSecret,
  SSO_PATH,
  type SsoAdminDeps,
  ssoProviderPath,
  updateProviderDomains,
  updateProviderSettings,
  verifyProviderDomains,
} from "../server/providers";
import type { AddProviderState, ProviderFormState, SsoProblem } from "../types";

// The admin's single sign-on actions. Each one: the admin session (Next has already checked
// the request's Origin), valibot, Turnstile on the forms with typed input, then the server
// function. Providers are shared by every admin, as clients are.

const PROBLEMS: Record<SsoProblem, string> = {
  "issuer-invalid-url": "Use the issuer's https:// address.",
  "issuer-unreachable": "We couldn't reach the issuer. Check the address, and that it's public.",
  "issuer-refused": "The issuer didn't answer with its discovery document. Check the address.",
  "issuer-too-large": "The issuer's discovery document is too large.",
  "issuer-unreadable": "The issuer answered with something that isn't a discovery document.",
  "issuer-incomplete": "The issuer's discovery document is missing endpoints we need.",
  "issuer-issuer-mismatch":
    "The discovery document names another issuer. Use the exact issuer it names.",
  "domain-taken": "Another provider already signs in one of these domains.",
  "not-found": "This provider is gone. Reload the page.",
  changed: "The domains changed while they were checked. Check them again.",
  confirmation: "Type the provider's name exactly.",
  failed: "The server couldn't save the provider. The reason is in its log.",
};

function deps(): SsoAdminDeps {
  return { call: callAuth, db, env: env() };
}

export async function addProviderAction(
  previous: AddProviderState,
  form: FormData,
): Promise<AddProviderState> {
  await requireAdmin(SSO_PATH);
  const attempt = previous.attempt + 1;
  const values = {
    name: text(form, "name"),
    issuer: text(form, "issuer"),
    clientId: text(form, "clientId"),
    domains: text(form, "domains"),
  };
  const parsed = parseForm(AddOidcProviderSchema, {
    ...values,
    clientSecret: text(form, "clientSecret"),
  });
  if (!parsed.ok) return { status: "editing", attempt, values, errors: parsed.errors };
  if (!(await formPassesTurnstile(form))) {
    return { status: "editing", attempt, values, formError: CAPTCHA_MESSAGE };
  }

  const result = await traceFlow("admin.sso_provider.create", () =>
    addOidcProvider(deps(), parsed.value),
  );
  if (!result.ok) {
    const message = PROBLEMS[result.problem];
    if (result.problem.startsWith("issuer-")) {
      return { status: "editing", attempt, values, errors: { issuer: message } };
    }
    if (result.problem === "domain-taken") {
      return { status: "editing", attempt, values, errors: { domains: message } };
    }
    return { status: "editing", attempt, values, formError: message };
  }
  return { status: "added", attempt, providerId: result.providerId, name: parsed.value.name };
}

export async function verifyDomainsAction(
  previous: ProviderFormState,
  form: FormData,
): Promise<ProviderFormState> {
  const attempt = previous.attempt + 1;
  const parsed = parseForm(ProviderRefSchema, fieldsOf(form));
  await requireAdmin(parsed.ok ? ssoProviderPath(parsed.value.providerId) : SSO_PATH);
  if (!parsed.ok) return { attempt, formError: PROBLEMS["not-found"] };

  const result = await traceFlow("admin.sso_provider.verify_domains", () =>
    verifyProviderDomains({ db, env: env() }, parsed.value.providerId),
  );
  if (!result.ok) return { attempt, formError: PROBLEMS[result.problem] };
  if (result.missing.length > 0) {
    return {
      attempt,
      notice: `No matching record yet for ${result.missing.join(", ")}. DNS changes can take a while to show; check again later.`,
    };
  }
  refresh();
  return { attempt, done: true };
}

export async function saveSettingsAction(
  previous: ProviderFormState,
  form: FormData,
): Promise<ProviderFormState> {
  const attempt = previous.attempt + 1;
  const parsed = parseForm(ProviderSettingsSchema, fieldsOf(form));
  await requireAdmin(SSO_PATH);
  if (!parsed.ok) return { attempt, errors: parsed.errors };
  if (!(await formPassesTurnstile(form))) return { attempt, formError: CAPTCHA_MESSAGE };

  const result = await traceFlow("admin.sso_provider.update", () =>
    updateProviderSettings({ db }, parsed.value),
  );
  if (!result.ok) return { attempt, formError: PROBLEMS[result.problem] };
  refresh();
  return { attempt, done: true };
}

export async function saveDomainsAction(
  previous: ProviderFormState,
  form: FormData,
): Promise<ProviderFormState> {
  const attempt = previous.attempt + 1;
  const parsed = parseForm(ProviderDomainsSchema, fieldsOf(form));
  await requireAdmin(SSO_PATH);
  if (!parsed.ok) return { attempt, errors: parsed.errors };
  if (!(await formPassesTurnstile(form))) return { attempt, formError: CAPTCHA_MESSAGE };

  const result = await traceFlow("admin.sso_provider.update_domains", () =>
    updateProviderDomains({ db }, parsed.value.providerId, parsed.value.domains),
  );
  if (!result.ok) {
    return result.problem === "domain-taken"
      ? { attempt, errors: { domains: PROBLEMS["domain-taken"] } }
      : { attempt, formError: PROBLEMS[result.problem] };
  }
  refresh();
  return { attempt, done: true };
}

export async function rotateSecretAction(
  previous: ProviderFormState,
  form: FormData,
): Promise<ProviderFormState> {
  const attempt = previous.attempt + 1;
  const parsed = parseForm(ProviderSecretSchema, fieldsOf(form));
  await requireAdmin(SSO_PATH);
  if (!parsed.ok) return { attempt, errors: parsed.errors };
  if (!(await formPassesTurnstile(form))) return { attempt, formError: CAPTCHA_MESSAGE };

  const result = await traceFlow("admin.sso_provider.rotate_secret", () =>
    rotateProviderSecret({ db }, parsed.value.providerId, parsed.value.clientSecret),
  );
  return result.ok ? { attempt, done: true } : { attempt, formError: PROBLEMS[result.problem] };
}

export async function deleteProviderAction(
  previous: ProviderFormState,
  form: FormData,
): Promise<ProviderFormState> {
  const attempt = previous.attempt + 1;
  const parsed = parseForm(DeleteProviderSchema, fieldsOf(form));
  await requireAdmin(SSO_PATH);
  if (!parsed.ok) return { attempt, errors: parsed.errors };
  if (!(await formPassesTurnstile(form))) return { attempt, formError: CAPTCHA_MESSAGE };

  const result = await traceFlow("admin.sso_provider.delete", () =>
    deleteProvider({ db }, parsed.value.providerId, parsed.value.confirmation),
  );
  if (!result.ok) {
    return result.problem === "confirmation"
      ? { attempt, errors: { confirmation: PROBLEMS.confirmation } }
      : { attempt, formError: PROBLEMS[result.problem] };
  }
  return { attempt, done: true };
}
