"use client";

import { LanguagesIcon } from "@nuvui/icons";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@nuvui/react";
import { useTransition } from "react";
import { chooseLanguageAction } from "./actions";
import { useI18n } from "./client";
import type { Locale } from "./locales";

export type LanguageChoice = { code: Locale; name: string };

/**
 * The languages that are on, each in its own name, beside the appearance menu. Choosing one
 * re-renders the page in it; what's typed in a form stays. Nothing when only one is on.
 */
export function LanguageMenu({ choices }: { choices: LanguageChoice[] }) {
  const { locale, common } = useI18n();
  const [pending, startTransition] = useTransition();
  if (choices.length < 2) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button intent="ghost" size="sm" aria-label={common.language.label} disabled={pending}>
          <LanguagesIcon size={16} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{common.language.label}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={locale}
          onValueChange={(code) => startTransition(() => chooseLanguageAction(code))}
        >
          {choices.map((choice) => (
            <DropdownMenuRadioItem key={choice.code} value={choice.code} lang={choice.code}>
              {choice.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
