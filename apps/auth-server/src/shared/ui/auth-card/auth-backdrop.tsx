"use client";

import { GradientBackground } from "@nuvui/backgrounds/gradient-background";
import { PauseIcon, PlayIcon } from "@nuvui/icons";
import { Button } from "@nuvui/react";
import { type ReactNode, useState } from "react";
import { AppearanceMenu } from "@/shared/appearance/appearance-menu";
import { useI18n } from "@/shared/i18n/client";
import { type LanguageChoice, LanguageMenu } from "@/shared/i18n/language-menu";

/**
 * The auth pages' moving gradient, in the theme's colors. Anything that moves for more than
 * five seconds needs a way to stop it (WCAG 2.2.2), hence the pause button.
 */
export function AuthBackdrop({
  languages,
  children,
}: {
  /** The languages that are on, for the language menu beside the appearance menu. */
  languages: LanguageChoice[];
  children: ReactNode;
}) {
  const { common } = useI18n();
  const [paused, setPaused] = useState(false);

  return (
    <GradientBackground className="auth-card__backdrop" scrim="soft" paused={paused}>
      <div className="auth-card__toolbar">
        <Button
          intent="ghost"
          size="sm"
          aria-label={common.pauseBackground}
          aria-pressed={paused}
          onClick={() => setPaused((now) => !now)}
        >
          {paused ? <PlayIcon size={16} /> : <PauseIcon size={16} />}
        </Button>
        <LanguageMenu choices={languages} />
        <AppearanceMenu />
      </div>
      {children}
    </GradientBackground>
  );
}
