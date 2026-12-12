import {
  Badge,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@nuvui/react";
import { env } from "@/shared/config/env";
import { getI18n } from "@/shared/i18n/server";
import { BackupCodesDialog } from "./backup-codes-dialog";
import { DisableDialog } from "./disable-dialog";
import { EnableDialog } from "./enable-dialog";

/**
 * The account's two-factor settings. A server component: whether it's on comes from the
 * session; only the dialogs run on the client.
 */
export async function TwoFactorSettings({
  enabled,
  required = false,
}: {
  enabled: boolean;
  /** An admin, or the setting for admins, requires it: it can't be turned off. */
  required?: boolean | undefined;
}) {
  const { appName } = env();
  const { t } = await getI18n();
  const text = t.twoFactorSettings;
  const explanation = required
    ? enabled
      ? text.requiredOn
      : text.requiredOff
    : enabled
      ? text.optionalOn
      : text.optionalOff;
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>{text.title}</h2>
        </CardTitle>
        <CardDescription>{text.description}</CardDescription>
        <CardAction>
          <Badge intent={enabled ? "success" : required ? "warning" : "neutral"}>
            {enabled ? text.on : required ? text.required : text.off}
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent>{explanation}</CardContent>
      {/* Turning two-factor on or off gives the session a new cookie, so the page re-renders
          with `enabled` flipped while that dialog is still open (showing the backup codes, or
          about to say it's off). Both keep their place in the tree, so React keeps them and
          their state; each shows its button only when it applies. */}
      <CardFooter>
        <EnableDialog available={!enabled} appName={appName} t={text} />
        {enabled ? <BackupCodesDialog appName={appName} t={text} /> : null}
        <DisableDialog available={enabled && !required} t={text} />
      </CardFooter>
    </Card>
  );
}
