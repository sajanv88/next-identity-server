"use server";

import * as v from "valibot";
import { SECURITY_PAGES } from "@/shared/auth/account-pages";
import { captchaToken, withCaptcha } from "@/shared/auth/captcha";
import { callAuth } from "@/shared/auth/server-endpoint";
import { requireSession } from "@/shared/auth/session";
import { env } from "@/shared/config/env";
import { errorText, localizeErrors } from "@/shared/i18n/messages";
import { getI18n } from "@/shared/i18n/server";
import { traceFlow } from "@/shared/telemetry/trace-flow";
import { parseForm } from "@/shared/validation/field-errors";
import { fieldsOf, text } from "@/shared/validation/form-data";
import {
  AddPasskeySchema,
  FinishAddPasskeySchema,
  PasskeyIdSchema,
  RenamePasskeySchema,
} from "../schemas/passkeys";
import {
  finishAddingPasskey,
  removePasskey,
  renamePasskey,
  startAddingPasskey,
} from "../server/passkeys";
import type { AddPasskeyState, PasskeyResult } from "../types";

// Each one: the session (Next has checked the Origin), valibot, then Better Auth with the
// browser's session cookie, which checks the passkey is theirs.

async function signedIn() {
  const session = await requireSession(SECURITY_PAGES.passkeys);
  return env().passkeys ? session : undefined;
}

export async function startAddPasskeyAction(
  previous: AddPasskeyState,
  form: FormData,
): Promise<AddPasskeyState> {
  const attempt = previous.attempt + 1;
  const name = text(form, "name");
  const { t } = await getI18n();
  if (!(await signedIn())) {
    return { step: "password", attempt, name, errors: {}, formError: errorText(t, "tryAgain") };
  }
  const parsed = parseForm(AddPasskeySchema, fieldsOf(form));
  if (!parsed.ok) {
    return { step: "password", attempt, name, errors: localizeErrors(parsed.errors, t) };
  }
  const started = await traceFlow("account.passkey.add", () =>
    startAddingPasskey(withCaptcha(callAuth, captchaToken(form)), parsed.value.password),
  );
  if (started.ok) {
    return { step: "device", attempt, name: parsed.value.name, options: started.options };
  }
  return {
    step: "password",
    attempt,
    name,
    errors: started.field ? { password: errorText(t, started.field) } : {},
    formError: started.form ? errorText(t, started.form) : undefined,
  };
}

export async function finishAddPasskeyAction(input: unknown): Promise<PasskeyResult> {
  const { t } = await getI18n();
  const parsed = v.safeParse(FinishAddPasskeySchema, input);
  if (!(await signedIn()) || !parsed.success) {
    return { ok: false, message: errorText(t, "passkeyNotAdded") };
  }
  const finished = await traceFlow("account.passkey.add", () =>
    finishAddingPasskey(callAuth, parsed.output.response, parsed.output.name),
  );
  return finished.ok ? finished : { ok: false, message: errorText(t, finished.message) };
}

export async function renamePasskeyAction(id: string, name: string): Promise<PasskeyResult> {
  const { t } = await getI18n();
  const parsedId = v.safeParse(PasskeyIdSchema, id);
  if (!(await signedIn()) || !parsedId.success) {
    return { ok: false, message: errorText(t, "tryAgain") };
  }
  const parsedName = parseForm(RenamePasskeySchema, { name });
  if (!parsedName.ok) {
    return { ok: false, message: localizeErrors(parsedName.errors, t).name ?? "" };
  }
  const renamed = await traceFlow("account.passkey.rename", () =>
    renamePasskey(callAuth, parsedId.output, parsedName.value.name),
  );
  return renamed ? { ok: true } : { ok: false, message: errorText(t, "tryAgain") };
}

export async function removePasskeyAction(id: string): Promise<PasskeyResult> {
  const { t } = await getI18n();
  const parsed = v.safeParse(PasskeyIdSchema, id);
  if (!(await signedIn()) || !parsed.success) {
    return { ok: false, message: errorText(t, "tryAgain") };
  }
  const removed = await traceFlow("account.passkey.remove", () =>
    removePasskey(callAuth, parsed.output),
  );
  return removed ? { ok: true } : { ok: false, message: errorText(t, "tryAgain") };
}
