"use client";

import { KeyIcon } from "@nuvui/icons";
import { Alert, AlertActions, AlertDescription, Button } from "@nuvui/react";
import {
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
  startAuthentication,
} from "@simplewebauthn/browser";
import { useEffect, useState, useTransition } from "react";
import { useI18n } from "@/shared/i18n/client";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { LeavingFor } from "@/shared/ui/leaving-for/leaving-for";
import { passkeySignInAction, passkeySignInOptionsAction } from "../../actions/passkey-sign-in";
import type { PasskeySignInState } from "../../types";
import "./passkey-sign-in.scss";

type Props = {
  oidcQuery: string;
  returnTo: string;
  restartUrl?: string | undefined;
  t: Pick<Dictionary["login"], "passkey" | "passkeyWaiting"> & { failed: string };
};

/** Cancelled or timed out: the person's choice, so nothing to say. */
function cancelled(error: unknown): boolean {
  return (
    error instanceof Error && (error.name === "NotAllowedError" || error.name === "AbortError")
  );
}

/**
 * "Sign in with a passkey" under the password form, and the browser's own offer of a passkey in
 * the email field (autofill). Shown only where the browser has WebAuthn; the server checks the
 * answer and continues an app's flow as the password form does.
 */
export function PasskeySignIn({ oidcQuery, returnTo, restartUrl, t }: Props) {
  const { common } = useI18n();
  const [supported, setSupported] = useState(false);
  const [state, setState] = useState<PasskeySignInState | null>(null);
  const [pending, startTransition] = useTransition();

  async function signInWith(autofill: boolean) {
    const optionsJSON = await passkeySignInOptionsAction();
    if (!optionsJSON) return;
    try {
      const response = await startAuthentication({
        optionsJSON,
        useBrowserAutofill: autofill,
      });
      setState(await passkeySignInAction({ response, oidcQuery, returnTo }));
    } catch (error) {
      if (!autofill) console.error("The browser didn't use the passkey:", error);
      if (!cancelled(error)) throw error;
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: started once, when the page opens.
  useEffect(() => {
    if (!browserSupportsWebAuthn()) return;
    setSupported(true);
    void browserSupportsWebAuthnAutofill().then((autofill) => {
      if (autofill) signInWith(true).catch(() => undefined);
    });
  }, []);

  if (!supported) return null;
  if (state?.status === "leaving") return <LeavingFor url={state.url} />;

  return (
    <div className="passkey-sign-in">
      {state?.status === "failed" ? (
        <Alert intent={state.expired ? "warning" : "danger"}>
          <AlertDescription>{state.message}</AlertDescription>
          {state.expired && restartUrl ? (
            <AlertActions>
              <Button asChild intent="secondary" size="sm">
                <a href={restartUrl}>{common.requestExpired.restart}</a>
              </Button>
            </AlertActions>
          ) : null}
        </Alert>
      ) : null}
      <Button
        intent="secondary"
        className="passkey-sign-in__button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setState(null);
            await signInWith(false).catch(() =>
              setState({ status: "failed", message: t.failed, expired: false }),
            );
          })
        }
      >
        <KeyIcon aria-hidden />
        {pending ? t.passkeyWaiting : t.passkey}
      </Button>
    </div>
  );
}
