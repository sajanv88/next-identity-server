import { Alert, AlertDescription, AlertTitle } from "@nuvui/react";
import { getI18n } from "@/shared/i18n/server";
import { AuthCard } from "@/shared/ui/auth-card/auth-card";
import { TextLink } from "@/shared/ui/text-link/text-link";
import type { ResetPasswordContext } from "../types";
import { ResetPasswordForm } from "./reset-password-form/reset-password-form";

/** /reset-password: the form for a good link, or why the link didn't work. */
export async function ResetPasswordScreen(context: ResetPasswordContext) {
  const { t } = await getI18n();
  const text = t.resetPassword;
  if (context.status === "invalid") {
    return (
      <AuthCard
        title={text.invalidTitle}
        footer={
          <p>
            <TextLink href={context.forgotPasswordHref}>{text.getNewLink}</TextLink>
          </p>
        }
      >
        <Alert intent="warning">
          <AlertTitle>{text.invalidAlertTitle}</AlertTitle>
          <AlertDescription>{text.invalidAlertBody}</AlertDescription>
        </Alert>
      </AuthCard>
    );
  }

  return (
    <AuthCard title={text.title}>
      <ResetPasswordForm
        token={context.token}
        next={context.next}
        forgotPasswordHref={context.forgotPasswordHref}
        t={text}
      />
    </AuthCard>
  );
}
