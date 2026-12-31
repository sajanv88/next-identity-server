"use client";

import { CodeBlock } from "@nuvui/chat";
import {
  Button,
  Checkbox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Fieldset,
  FieldsetLegend,
  VisuallyHidden,
} from "@nuvui/react";
import { useId } from "react";
import { EVENT_GROUPS } from "../../event-groups";
import type { EventPreviews } from "../../types";
import "./event-choices.scss";

type EventChoicesProps = {
  previews: EventPreviews;
  /** The events checked when the form opens. */
  checked: readonly string[];
  /** Which preview to show: with the person's email and name, or ids only. */
  personal: boolean;
  error?: string | undefined;
};

/** The events as checkboxes in groups, each with what a receiver gets for it. */
export function EventChoices({ previews, checked, personal, error }: EventChoicesProps) {
  const prefix = useId();
  const errorId = `${prefix}-error`;
  return (
    <div className="event-choices">
      {EVENT_GROUPS.map((group) => (
        <Fieldset key={group.label} className="event-choices__group">
          <FieldsetLegend className="event-choices__legend">{group.label}</FieldsetLegend>
          {group.events.map((event) => {
            const id = `${prefix}-${event.type}`;
            return (
              <Collapsible key={event.type} className="event-choices__event">
                <div className="event-choices__row">
                  <Checkbox
                    id={id}
                    name="events"
                    value={event.type}
                    defaultChecked={checked.includes(event.type)}
                    {...(error ? { "aria-describedby": errorId } : {})}
                  />
                  <label htmlFor={id} className="event-choices__label">
                    {event.label}
                    <code className="event-choices__type">{event.type}</code>
                  </label>
                  <CollapsibleTrigger asChild>
                    <Button intent="ghost" size="sm" className="event-choices__toggle">
                      Payload<VisuallyHidden> of {event.type}</VisuallyHidden>
                    </Button>
                  </CollapsibleTrigger>
                </div>
                <CollapsibleContent>
                  <div className="event-choices__preview">
                    <CodeBlock
                      code={personal ? previews[event.type].personal : previews[event.type].plain}
                      language="json"
                      title="The token's claims"
                      label={`What a receiver gets for ${event.type}`}
                    />
                  </div>
                </CollapsibleContent>
              </Collapsible>
            );
          })}
        </Fieldset>
      ))}
      {error ? (
        <p id={errorId} role="alert" className="event-choices__error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
