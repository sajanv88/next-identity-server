"use server";

import { db } from "@repo/db";
import { refresh } from "next/cache";
import { endOrganizationPolicySessions, getTwoFactorDomains } from "@/shared/auth/auth";
import { CAPTCHA_MESSAGE } from "@/shared/auth/auth-errors";
import { callAuth } from "@/shared/auth/server-endpoint";
import { requireAdmin } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import { formPassesTurnstile } from "@/shared/security/turnstile-form";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { parseForm } from "@/shared/validation/field-errors";
import { fieldsOf, text } from "@/shared/validation/form-data";
import { SSO_PROBLEMS } from "../problems";
import {
  AddOidcProviderSchema,
  AddSamlProviderSchema,
  DeleteProviderSchema,
  ProviderDomainsSchema,
  ProviderMetadataSchema,
  ProviderRefSchema,
  ProviderSecretSchema,
  ProviderSettingsSchema,
} from "../schemas/sso-provider";
import {
  addOidcProvider,
  addSamlProvider,
  deleteProvider,
  replaceSamlMetadata,
  rotateProviderSecret,
  SSO_PATH,
  type SsoAdminDeps,
  ssoProviderPath,
  updateProviderDomains,
  updateProviderSettings,
  verifyProviderDomains,
} from "../server/providers";
import type { AddProviderState, ProviderFormState } from "../types";

// The admin's single sign-on actions. Each one: the admin session (Next has already checked
// the request's Origin), valibot, Turnstile on the forms with typed input, then the server
// function. Providers are shared by every admin, as clients are.

function deps(): SsoAdminDeps {
  return { call: callAuth, db, env: env(), endPolicySessions: endOrganizationPolicySessions };
}

function metadataField(values: { metadataXml: string }) {
  return values.metadataXml.trim() ? ("metadataXml" as const) : ("metadataUrl" as const);
}

export async function addProviderAction(
  previous: AddProviderState,
  form: FormData,
): Promise<AddProviderState> {
  await requireAdmin(SSO_PATH);
  const attempt = previous.attempt + 1;
  const values = {
    protocol: text(form, "protocol") === "saml" ? "saml" : "oidc",
    name: text(form, "name"),
    issuer: text(form, "issuer"),
    clientId: text(form, "clientId"),
    metadataUrl: text(form, "metadataUrl"),
    metadataXml: text(form, "metadataXml"),
    domains: text(form, "domains"),
  };
  const saml = values.protocol === "saml";
  const parsed = saml
    ? parseForm(AddSamlProviderSchema, values)
    : parseForm(AddOidcProviderSchema, { ...values, clientSecret: text(form, "clientSecret") });
  if (!parsed.ok) return { status: "editing", attempt, values, errors: parsed.errors };
  if (!(await formPassesTurnstile(form))) {
    return { status: "editing", attempt, values, formError: CAPTCHA_MESSAGE };
  }

  const result = await traceFlow(
    "admin.sso_provider.create",
    () =>
      "clientSecret" in parsed.value
        ? addOidcProvider(deps(), parsed.value)
        : addSamlProvider(deps(), parsed.value),
    { "sso.protocol": values.protocol },
  );
  if (!result.ok) {
    const message = SSO_PROBLEMS[result.problem];
    if (result.problem.startsWith("issuer-")) {
      return { status: "editing", attempt, values, errors: { issuer: message } };
    }
    if (result.problem === "domain-taken") {
      return { status: "editing", attempt, values, errors: { domains: message } };
    }
    if (result.problem !== "failed") {
      return { status: "editing", attempt, values, errors: { [metadataField(values)]: message } };
    }
    return { status: "editing", attempt, values, formError: message };
  }
  refresh();
  return { status: "added", attempt, providerId: result.providerId, name: parsed.value.name };
}

export async function verifyDomainsAction(
  previous: ProviderFormState,
  form: FormData,
): Promise<ProviderFormState> {
  const attempt = previous.attempt + 1;
  const parsed = parseForm(ProviderRefSchema, fieldsOf(form));
  await requireAdmin(parsed.ok ? ssoProviderPath(parsed.value.providerId) : SSO_PATH);
  if (!parsed.ok) return { attempt, formError: SSO_PROBLEMS["not-found"] };

  const result = await traceFlow("admin.sso_provider.verify_domains", () =>
    verifyProviderDomains(
      { db, env: env(), endPolicySessions: endOrganizationPolicySessions },
      parsed.value.providerId,
    ),
  );
  if (!result.ok) return { attempt, formError: SSO_PROBLEMS[result.problem] };
  getTwoFactorDomains().clear();
  // Each domain is verified on its own, so the page shows the ones found even while others wait.
  refresh();
  if (result.missing.length > 0) {
    return {
      attempt,
      notice: `No matching record yet for ${result.missing.join(", ")}. DNS changes can take a while to show; check again later.`,
    };
  }
  return { attempt, done: true };
}

export async function saveSettingsAction(
  previous: ProviderFormState,
  form: FormData,
): Promise<ProviderFormState> {
  const attempt = previous.attempt + 1;
  const parsed = parseForm(ProviderSettingsSchema, fieldsOf(form));
  const session = await requireAdmin(SSO_PATH);
  if (!parsed.ok) return { attempt, errors: parsed.errors };
  if (!(await formPassesTurnstile(form))) return { attempt, formError: CAPTCHA_MESSAGE };

  const result = await traceFlow("admin.sso_provider.update", () =>
    updateProviderSettings(
      {
        db,
        call: callAuth,
        endPolicySessions: endOrganizationPolicySessions,
        actorUserId: session.user.id,
      },
      parsed.value,
    ),
  );
  if (!result.ok) return { attempt, formError: SSO_PROBLEMS[result.problem] };
  getTwoFactorDomains().clear();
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
      ? { attempt, errors: { domains: SSO_PROBLEMS["domain-taken"] } }
      : { attempt, formError: SSO_PROBLEMS[result.problem] };
  }
  getTwoFactorDomains().clear();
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
  return result.ok ? { attempt, done: true } : { attempt, formError: SSO_PROBLEMS[result.problem] };
}

export async function replaceMetadataAction(
  previous: ProviderFormState,
  form: FormData,
): Promise<ProviderFormState> {
  const attempt = previous.attempt + 1;
  const parsed = parseForm(ProviderMetadataSchema, fieldsOf(form));
  await requireAdmin(SSO_PATH);
  if (!parsed.ok) return { attempt, errors: parsed.errors };
  if (!(await formPassesTurnstile(form))) return { attempt, formError: CAPTCHA_MESSAGE };

  const result = await traceFlow("admin.sso_provider.replace_metadata", () =>
    replaceSamlMetadata({ db, env: env() }, parsed.value.providerId, parsed.value),
  );
  if (!result.ok) {
    return result.problem === "not-found"
      ? { attempt, formError: SSO_PROBLEMS["not-found"] }
      : { attempt, errors: { [metadataField(parsed.value)]: SSO_PROBLEMS[result.problem] } };
  }
  refresh();
  return { attempt, done: true };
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
    deleteProvider({ db, call: callAuth }, parsed.value.providerId, parsed.value.confirmation),
  );
  if (!result.ok) {
    return result.problem === "confirmation"
      ? { attempt, errors: { confirmation: SSO_PROBLEMS.confirmation } }
      : { attempt, formError: SSO_PROBLEMS[result.problem] };
  }
  getTwoFactorDomains().clear();
  return { attempt, done: true };
}
