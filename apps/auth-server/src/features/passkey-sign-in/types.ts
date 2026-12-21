import type { ErrorKey } from "@/shared/i18n/messages";

export type PasskeySignInRefusal = { kind: "message"; message: ErrorKey } | { kind: "expired" };

/** What the button shows after a try: a refusal, or the app's site it's leaving for. */
export type PasskeySignInState =
  | { status: "failed"; message: string; expired: boolean }
  | { status: "leaving"; url: string };
