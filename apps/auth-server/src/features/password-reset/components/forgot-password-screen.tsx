import { rich } from "@/shared/i18n/rich";
import { getI18n } from "@/shared/i18n/server";
import { AuthCard } from "@/shared/ui/auth-card/auth-card";
import { TextLink } from "@/shared/ui/text-link/text-link";
import type { ForgotPasswordContext } from "../types";
import { ForgotPasswordForm } from "./forgot-password-form/forgot-password-form";

export async function ForgotPasswordScreen({ next, loginHref, retryHref }: ForgotPasswordContext) {
  const { t } = await getI18n();
  return (
    <AuthCard
      title={t.forgotPassword.title}
      description={t.forgotPassword.description}
      footer={
        <p>
          {rich(t.forgotPassword.remembered, {
            link: <TextLink href={loginHref}>{t.forgotPassword.signIn}</TextLink>,
          })}
        </p>
      }
    >
      <ForgotPasswordForm next={next} retryHref={retryHref} t={t.forgotPassword} />
    </AuthCard>
  );
}
