"use client";

import {
  Field,
  FieldControl,
  FieldDescription,
  FieldLabel,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  NativeSelect,
  Switch,
  toast,
} from "@nuvui/react";
import { useActionState, useEffect, useRef } from "react";
import { AuthForm, SubmitButton } from "@/shared/ui/auth-form/auth-form";
import { saveLanguagesAction } from "../../actions/languages";
import type { LanguageRow } from "../../server/languages";
import type { LanguagesState } from "../../types";
import "./languages-form.scss";

const INITIAL: LanguagesState = { attempt: 0, errors: {}, saved: false };

/**
 * A switch for each language the server ships, and the default among them. One form, posted
 * whole: it works without JavaScript, and the server checks the default is on.
 */
export function LanguagesForm({ rows }: { rows: LanguageRow[] }) {
  const [state, action, pending] = useActionState(saveLanguagesAction, INITIAL);
  const { errors } = state;
  const current = rows.find((row) => row.isDefault)?.code;
  // Each answer as a toast: saved, or why not. Once per answer (attempt).
  const announced = useRef(0);
  useEffect(() => {
    if (state.attempt === announced.current) return;
    announced.current = state.attempt;
    if (state.saved) {
      toast("Languages saved. This server uses them now; other servers within 30 seconds.", {
        intent: "success",
      });
      return;
    }
    const problem = state.errors.enabled ?? state.errors.defaultLocale;
    if (problem) toast("Languages not saved", { intent: "danger", description: problem });
  }, [state]);
  return (
    <AuthForm
      key={state.attempt}
      action={action}
      focus={errors.defaultLocale ? "defaultLocale" : undefined}
    >
      <ItemGroup variant="outline" aria-label="Languages">
        {rows.map((row) => (
          <Item key={row.code}>
            <ItemContent>
              <ItemTitle id={`language-${row.code}`} lang={row.code}>
                {row.name}
              </ItemTitle>
              <ItemDescription>
                {row.englishName} · <code>{row.code}</code>
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                name="enabled"
                value={row.code}
                defaultChecked={row.enabled}
                aria-labelledby={`language-${row.code}`}
              />
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
      <Field required>
        <FieldLabel>Default language</FieldLabel>
        <FieldControl>
          <NativeSelect name="defaultLocale" defaultValue={current}>
            {rows.map((row) => (
              <option key={row.code} value={row.code}>
                {row.englishName} ({row.name})
              </option>
            ))}
          </NativeSelect>
        </FieldControl>
        <FieldDescription>
          What people see when neither they, their app nor their browser picks a language that's on.
        </FieldDescription>
      </Field>
      <div className="languages-form__actions">
        <SubmitButton pending={pending} pendingLabel="Saving…" fill={false}>
          Save
        </SubmitButton>
      </div>
    </AuthForm>
  );
}
