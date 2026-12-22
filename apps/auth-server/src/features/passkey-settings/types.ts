import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/browser";
import type { FieldErrors } from "@/shared/validation/field-errors";
import type { AddPasskeyField } from "./schemas/passkeys";

/** A passkey as My profile lists it. */
export type PasskeyRow = {
  id: string;
  /** Its name, else its authenticator's, else empty for the screen's "Passkey". */
  label: string;
  /** Kept in a password manager or synced between devices, rather than on one device. */
  synced: boolean;
  createdAt: string;
};

export type AddPasskeyState =
  | {
      step: "password";
      attempt: number;
      name: string;
      errors: FieldErrors<AddPasskeyField>;
      formError?: string | undefined;
    }
  | {
      step: "device";
      attempt: number;
      name: string;
      options: PublicKeyCredentialCreationOptionsJSON;
    };

export type PasskeyResult = { ok: true } | { ok: false; message: string };
