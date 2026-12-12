"use client";

import { Field, FieldControl, FieldLabel, NativeSelect, toast } from "@nuvui/react";
import { useActionState, useEffect, useRef } from "react";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import type { LanguageChoice } from "@/shared/i18n/language-menu";
import type { Locale } from "@/shared/i18n/locales";
import { AuthForm, SubmitButton } from "@/shared/ui/auth-form/auth-form";
import { saveLanguageAction } from "../../actions/language";
import type { LanguageState } from "../../types";
import "./language-form.scss";

const INITIAL: LanguageState = { attempt: 0, saved: false };

export function LanguageForm({
  current,
  choices,
  t,
}: {
  current: Locale;
  choices: LanguageChoice[];
  t: Dictionary["profile"];
}) {
  const [state, action, pending] = useActionState(saveLanguageAction, INITIAL);
  // Once per answer: switching language re-renders with a new `t`.
  const announced = useRef(0);
  useEffect(() => {
    if (state.attempt === announced.current) return;
    announced.current = state.attempt;
    if (state.saved) toast(t.languageSaved, { intent: "success" });
  }, [state, t.languageSaved]);
  return (
    // Keyed by the language: the menu can change it, and a select keeps its first value.
    <AuthForm key={`${state.attempt}-${current}`} action={action}>
      <div className="language-form__row">
        <Field>
          <FieldLabel>{t.languageLabel}</FieldLabel>
          <FieldControl>
            <NativeSelect name="locale" defaultValue={current}>
              {choices.map((choice) => (
                <option key={choice.code} value={choice.code} lang={choice.code}>
                  {choice.name}
                </option>
              ))}
            </NativeSelect>
          </FieldControl>
        </Field>
        <SubmitButton pending={pending} pendingLabel={t.saving} fill={false}>
          {t.save}
        </SubmitButton>
      </div>
    </AuthForm>
  );
}
