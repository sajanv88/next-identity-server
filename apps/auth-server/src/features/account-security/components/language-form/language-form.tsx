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

/** The account's language: its pages and its emails. Works without JavaScript. */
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
  // Said as a toast, once per answer, in the language just chosen (the page re-renders in it,
  // so `t` changes too: `announced` keeps that from saying it twice).
  const announced = useRef(0);
  useEffect(() => {
    if (state.attempt === announced.current) return;
    announced.current = state.attempt;
    if (state.saved) toast(t.languageSaved, { intent: "success" });
  }, [state, t.languageSaved]);
  return (
    // Keyed by the language too: the menu changes it without this form, and a select keeps the
    // value it started with.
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
