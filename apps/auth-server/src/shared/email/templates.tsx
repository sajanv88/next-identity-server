import type { ReactElement } from "react";
import { render, toPlainText } from "react-email";
import { getDictionary } from "@/shared/i18n/dictionaries";
import type { Brand, EmailWords } from "./components/email-layout";
import AccountDeleted, { type AccountDeletedProps } from "./emails/account-deleted";
import AccountDisabled, { type AccountDisabledProps } from "./emails/account-disabled";
import AccountEnabled, { type AccountEnabledProps } from "./emails/account-enabled";
import AppAccessRemoved, { type AppAccessRemovedProps } from "./emails/app-access-removed";
import ExistingAccount, { type ExistingAccountProps } from "./emails/existing-account";
import MagicLink, { type MagicLinkProps } from "./emails/magic-link";
import ManagementRequest, {
  type ManagementRequestProps,
  managementRequestSubject,
} from "./emails/management-request";
import PasskeyAdded, { type PasskeyAddedProps } from "./emails/passkey-added";
import ResetPassword, { type ResetPasswordProps } from "./emails/reset-password";
import TwoFactorReset, { type TwoFactorResetProps } from "./emails/two-factor-reset";
import VerifyEmail, { type VerifyEmailProps } from "./emails/verify-email";
import WebhookFailed, {
  type WebhookFailedProps,
  webhookFailedSubject,
} from "./emails/webhook-failed";
import type { EmailContent } from "./types";

// The emails are React Email components in ./emails (`pnpm email:dev` previews them). React
// escapes every value put into the HTML, the URLs Better Auth built included. The plain-text
// part is made from the same HTML, so the two always say the same thing.

const PLAIN_TEXT = {
  // html-to-text shouts headings by default.
  selectors: [{ selector: "h1", options: { uppercase: false } }],
};

async function renderEmail(
  subject: string,
  appName: string,
  email: ReactElement,
): Promise<EmailContent> {
  const html = await render(email);
  return { subject: `${subject} · ${appName}`, html, text: toPlainText(html, PLAIN_TEXT) };
}

async function localized(
  props: Brand,
  subject: (words: EmailWords) => string,
  email: (words: EmailWords) => ReactElement,
): Promise<EmailContent> {
  const words = (await getDictionary(props.locale ?? "en")).emails;
  return renderEmail(subject(words), props.appName, email(words));
}

export function verifyEmailTemplate(props: VerifyEmailProps): Promise<EmailContent> {
  return localized(
    props,
    (words) => words.verifyEmail.subject,
    (words) => <VerifyEmail {...props} words={words} />,
  );
}

export function resetPasswordTemplate(props: ResetPasswordProps): Promise<EmailContent> {
  return localized(
    props,
    (words) => words.resetPassword.subject,
    (words) => <ResetPassword {...props} words={words} />,
  );
}

export function magicLinkTemplate(props: MagicLinkProps): Promise<EmailContent> {
  return localized(
    props,
    (words) => words.magicLink.subject,
    (words) => <MagicLink {...props} words={words} />,
  );
}

export function existingAccountTemplate(props: ExistingAccountProps): Promise<EmailContent> {
  return localized(
    props,
    (words) => words.existingAccount.subject,
    (words) => <ExistingAccount {...props} words={words} />,
  );
}

export function accountDisabledTemplate(props: AccountDisabledProps): Promise<EmailContent> {
  return localized(
    props,
    (words) => words.accountDisabled.subject,
    (words) => <AccountDisabled {...props} words={words} />,
  );
}

export function accountEnabledTemplate(props: AccountEnabledProps): Promise<EmailContent> {
  return localized(
    props,
    (words) => words.accountEnabled.subject,
    (words) => <AccountEnabled {...props} words={words} />,
  );
}

export function appAccessRemovedTemplate(props: AppAccessRemovedProps): Promise<EmailContent> {
  return localized(
    props,
    (words) => words.appAccessRemoved.subject,
    (words) => <AppAccessRemoved {...props} words={words} />,
  );
}

export function passkeyAddedTemplate(props: PasskeyAddedProps): Promise<EmailContent> {
  return localized(
    props,
    (words) => words.passkeyAdded.subject,
    (words) => <PasskeyAdded {...props} words={words} />,
  );
}

export function twoFactorResetTemplate(props: TwoFactorResetProps): Promise<EmailContent> {
  return localized(
    props,
    (words) => words.twoFactorReset.subject,
    (words) => <TwoFactorReset {...props} words={words} />,
  );
}

export function accountDeletedTemplate(props: AccountDeletedProps): Promise<EmailContent> {
  return localized(
    props,
    (words) => words.accountDeleted.subject,
    (words) => <AccountDeleted {...props} words={words} />,
  );
}

/** To the admins: always English, like the admin screens. */
export function managementRequestTemplate(props: ManagementRequestProps): Promise<EmailContent> {
  return renderEmail(managementRequestSubject, props.appName, <ManagementRequest {...props} />);
}

/** To the admins: always English, like the admin screens. */
export function webhookFailedTemplate(props: WebhookFailedProps): Promise<EmailContent> {
  return renderEmail(webhookFailedSubject, props.appName, <WebhookFailed {...props} />);
}
