"use client";

import { OtpField as NuvOtpField, PasswordInput as NuvPasswordInput } from "@nuvui/react";
import type { ComponentProps } from "react";
import { useI18n } from "@/shared/i18n/client";
import { format } from "@/shared/i18n/format";
import "./code-field.scss";

// nuvui's inputs, with the names they give their own buttons and boxes translated.

export function PasswordInput(props: ComponentProps<typeof NuvPasswordInput>) {
  const { common } = useI18n();
  return (
    <NuvPasswordInput showLabel={common.showPassword} hideLabel={common.hidePassword} {...props} />
  );
}

export function OtpField(props: ComponentProps<typeof NuvOtpField>) {
  const { common } = useI18n();
  return (
    <NuvOtpField
      inputLabel={(position, length) => format(common.codeCharacter, { position, length })}
      {...props}
    />
  );
}
