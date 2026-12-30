"use client";

import { GradientBackground } from "@nuvui/backgrounds/gradient-background";
import { ArrowRightIcon, RepositoryIcon } from "@nuvui/icons";
import { Button } from "@nuvui/react";
import { useState } from "react";
import { REPO_URL } from "@/content/site";
import { PauseButton } from "../pause-button/pause-button";
import "./call-to-action.scss";

export function CallToAction() {
  const [paused, setPaused] = useState(false);

  return (
    <section className="call-to-action" aria-labelledby="call-to-action-title">
      <GradientBackground className="call-to-action__panel" scrim="soft" paused={paused}>
        <h2 className="call-to-action__title" id="call-to-action-title">
          Your identity layer, in your cluster this week
        </h2>
        <p className="call-to-action__text">
          Run it on your machine in five minutes, sign in to the example app through it, connect
          your first customer's company, and ship it with the Helm chart.
        </p>
        <div className="call-to-action__actions">
          <Button asChild size="lg">
            <a href="#quick-start">
              Get started
              <ArrowRightIcon size={16} />
            </a>
          </Button>
          <Button asChild size="lg" intent="secondary">
            <a href={REPO_URL}>
              <RepositoryIcon size={16} />
              Star on GitHub
            </a>
          </Button>
        </div>
        <PauseButton
          className="call-to-action__pause"
          paused={paused}
          onToggle={() => setPaused((now) => !now)}
        />
      </GradientBackground>
    </section>
  );
}
