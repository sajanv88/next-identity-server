import "server-only";
import { type Attributes, SpanStatusCode, trace } from "@opentelemetry/api";
import { TELEMETRY_SCOPE, telemetryInstruments } from "./instruments";

// No Next.js import here: `createAuth`'s own code (the token exchange grant) traces through
// this module, and the seed and provisioning bundles run `createAuth` in plain Node, which can't
// load `next/navigation`. Server actions use `traceFlow` (trace-flow.ts), which adds Next's
// redirect() and notFound() on top.

/**
 * Every step this app traces: the span's name, and `auth.flow` on its metric. A new server
 * action that signs someone in, changes their credentials or changes a client gets one here.
 */
export type AuthFlow =
  | "auth.login"
  | "auth.signup"
  | "auth.signup.resend_verification"
  | "auth.password_reset.request"
  | "auth.password_reset.complete"
  | "auth.magic_link.request"
  | "auth.passkey.sign_in"
  | "auth.two_factor.verify"
  | "auth.two_factor.continue"
  | "auth.social.start"
  | "auth.sso.start"
  | "auth.consent"
  | "auth.consent.switch_account"
  | "auth.select_account"
  | "auth.select_account.remove"
  | "auth.account.switch"
  | "auth.sign_out"
  | "account.language.change"
  | "account.password.change"
  | "account.delete"
  | "account.session.revoke"
  | "account.passkey.add"
  | "account.passkey.rename"
  | "account.passkey.remove"
  | "account.sign_out_everywhere"
  | "account.two_factor.setup.start"
  | "account.two_factor.setup.confirm"
  | "account.two_factor.backup_codes"
  | "account.two_factor.disable"
  | "admin.client.create"
  | "admin.client.rotate_secret"
  | "admin.client.update"
  | "admin.client.delete"
  | "admin.client.disable"
  | "admin.client.enable"
  | "admin.registration_token.create"
  | "admin.registration_token.revoke"
  | "admin.sso_provider.create"
  | "admin.sso_provider.verify_domains"
  | "admin.sso_provider.update"
  | "admin.sso_provider.update_domains"
  | "admin.sso_provider.rotate_secret"
  | "admin.sso_provider.replace_metadata"
  | "admin.sso_provider.delete"
  | "admin.locales.update"
  | "admin.organization.domain_remove"
  | "admin.organization.setup_links_end"
  | "admin.organization.scim_token_create"
  | "admin.organization.scim_token_revoke"
  | "admin.organization.platform_set"
  | "setup.start"
  | "setup.domains_check"
  | "setup.provider_add"
  | "setup.provider_test"
  | "setup.provider_on"
  | "setup.require_sso"
  | "setup.scim_token_create"
  | "setup.scim_token_revoke"
  | "admin.trusted_origin.add"
  | "admin.trusted_origin.remove"
  | "admin.webhooks.on"
  | "admin.webhooks.off"
  | "admin.webhook.create"
  | "admin.webhook.update"
  | "admin.webhook.disable"
  | "admin.webhook.enable"
  | "admin.webhook.delete"
  | "admin.webhook.test"
  | "admin.webhook.resend"
  | "admin.user.disable"
  | "admin.user.enable"
  | "admin.user.sign_out"
  | "admin.user.grant_remove"
  | "admin.user.role"
  | "admin.user.two_factor.require"
  | "admin.user.two_factor.reset"
  | "admin.user.delete"
  | "admin.management_request.approve"
  | "admin.management_request.deny"
  | "oauth.token_exchange";

/** Outcomes are metric attributes: short fixed words only, never text from a request. */
const OUTCOME = /^[a-z][a-z0-9_-]{0,39}$/;

function word(value: unknown): string | undefined {
  return typeof value === "string" && OUTCOME.test(value) ? value : undefined;
}

/** A problem's name: "message" is a refusal explained in words, the rest name themselves. */
function problemName(problem: unknown): string | undefined {
  if (typeof problem === "string") return word(problem);
  if (problem && typeof problem === "object" && "kind" in problem) {
    return problem.kind === "message" ? "refused" : word(problem.kind);
  }
  return undefined;
}

/**
 * The outcome of a step, read from what the feature's server function returned: its `kind`
 * ("sent", "two-factor", "verified"…), a problem's name, `ok` / `failed`, or a boolean. Anything
 * else is "other", so a metric never gets an attribute value nobody chose.
 */
export function outcomeOf(result: unknown): string {
  if (result === undefined || result === true) return "ok";
  if (result === false) return "failed";
  if (typeof result !== "object" || result === null) return "other";
  if ("kind" in result) {
    if (result.kind === "problem" && "problem" in result) {
      return problemName(result.problem) ?? "other";
    }
    return word(result.kind) ?? "other";
  }
  if ("ok" in result) {
    if (result.ok === true) return "ok";
    return ("problem" in result ? problemName(result.problem) : undefined) ?? "failed";
  }
  return "other";
}

/**
 * Runs one step of an auth flow in its own span, `flow`, under the request's span (Better Auth's
 * endpoint and database spans nest under it in turn), and records its duration by outcome in
 * the `auth.flow.duration` histogram. The span gets `auth.flow`, `auth.outcome` and
 * `attributes`; never put an email, name, password, code or token in them. A thrown error
 * marks the span as failed with only the error's type (messages can carry query parameters),
 * unless `isWayOut` says it's a way out rather than a failure: the outcome is then "redirect".
 */
export async function traceStep<T>(
  flow: AuthFlow,
  run: () => Promise<T>,
  attributes: Attributes = {},
  isWayOut: (error: unknown) => boolean = () => false,
): Promise<T> {
  const tracer = trace.getTracer(TELEMETRY_SCOPE);
  return tracer.startActiveSpan(
    flow,
    { attributes: { ...attributes, "auth.flow": flow } },
    async (span) => {
      const started = performance.now();
      const finish = (outcome: string) => {
        span.setAttribute("auth.outcome", outcome);
        span.end();
        telemetryInstruments().flowDuration.record((performance.now() - started) / 1000, {
          "auth.flow": flow,
          "auth.outcome": outcome,
        });
      };
      try {
        const result = await run();
        finish(outcomeOf(result));
        return result;
      } catch (error) {
        if (isWayOut(error)) {
          finish("redirect");
        } else {
          const type = error instanceof Error ? error.name : typeof error;
          span.setAttribute("error.type", type);
          span.setStatus({ code: SpanStatusCode.ERROR, message: type });
          finish("error");
        }
        throw error;
      }
    },
  );
}
