import { Alert, AlertDescription, AlertTitle } from "@nuvui/react";
import { authPageHref } from "@/shared/auth/auth-pages";
import { rich } from "@/shared/i18n/rich";
import { getI18n } from "@/shared/i18n/server";
import { AuthCard } from "@/shared/ui/auth-card/auth-card";
import { TextLink } from "@/shared/ui/text-link/text-link";
import { ResendVerificationForm } from "./resend-verification-form/resend-verification-form";
import "./verify-email-failed-screen.scss";

/** Where a confirmation link that didn't work lands: why, and a way to get a new one. */
export async function VerifyEmailFailedScreen({ next }: { next: string }) {
  const { t } = await getI18n();
  return (
    <AuthCard
      title={t.verifyEmail.title}
      footer={
        <p>
          {rich(t.verifyEmail.alreadyConfirmed, {
            link: <TextLink href={authPageHref("login")}>{t.verifyEmail.signIn}</TextLink>,
          })}
        </p>
      }
    >
      <div className="verify-email-failed">
        <Alert intent="warning">
          <AlertTitle>{t.verifyEmail.expiredTitle}</AlertTitle>
          <AlertDescription>{t.verifyEmail.expiredBody}</AlertDescription>
        </Alert>
        <ResendVerificationForm next={next} t={t.verifyEmail} />
      </div>
    </AuthCard>
  );
}
