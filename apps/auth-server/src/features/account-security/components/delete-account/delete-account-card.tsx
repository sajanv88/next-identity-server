import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@nuvui/react";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { format } from "@/shared/i18n/format";
import type { AccountDeletion } from "../../types";
import { DeleteAccountDialog } from "./delete-account-dialog";

/** The last card on the Password page: deleting the account, or why it can't be done here. */
export function DeleteAccountCard({
  deletion,
  email,
  t,
}: {
  deletion: AccountDeletion;
  email: string;
  t: Dictionary["profile"];
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>{t.deleteTitle}</h2>
        </CardTitle>
        <CardDescription>
          {deletion.kind === "managed"
            ? format(t.deleteManaged, { organization: deletion.organization })
            : deletion.kind === "needs-password"
              ? t.deleteNeedsPassword
              : t.deleteDescription}
        </CardDescription>
      </CardHeader>
      {deletion.kind === "offered" ? (
        <CardContent>
          <DeleteAccountDialog email={email} t={t} />
        </CardContent>
      ) : null}
    </Card>
  );
}
