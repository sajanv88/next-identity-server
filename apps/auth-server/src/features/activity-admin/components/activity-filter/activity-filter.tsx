import { Button, Field, FieldControl, FieldLabel, Input, Label, NativeSelect } from "@nuvui/react";
import { ACTIVITY_EVENT_TYPES } from "@repo/db";
import Form from "next/form";
import Link from "next/link";
import { ACTIVITY_PATH } from "../../paths";
import type { ActivityPage } from "../../server/activity";
import { eventName } from "../../server/words";
import "./activity-filter.scss";

/**
 * What to show, as a GET form: the filter is the URL, so it can be shared, the back button
 * works, and it works before JavaScript loads.
 */
export function ActivityFilter({
  shown,
  filtered,
}: {
  shown: ActivityPage["shown"];
  filtered: boolean;
}) {
  return (
    <Form action={ACTIVITY_PATH} className="activity-filter" role="search" aria-label="Activity">
      {/* aria-labelledby as Field gives the inputs: a page can hold a hidden copy of the form. */}
      <div className="activity-filter__field">
        <Label id="activity-type-label" htmlFor="activity-type">
          What
        </Label>
        <NativeSelect
          id="activity-type"
          aria-labelledby="activity-type-label"
          name="type"
          defaultValue={shown.type ?? ""}
        >
          <option value="">Everything</option>
          {ACTIVITY_EVENT_TYPES.map((type) => (
            <option key={type} value={type}>
              {eventName(type)}
            </option>
          ))}
        </NativeSelect>
      </div>
      <Field>
        <FieldLabel>Person's email</FieldLabel>
        <FieldControl>
          <Input
            name="email"
            type="email"
            defaultValue={shown.email}
            maxLength={254}
            autoComplete="off"
          />
        </FieldControl>
      </Field>
      <Field>
        <FieldLabel>App's client ID</FieldLabel>
        <FieldControl>
          <Input name="app" defaultValue={shown.app} maxLength={2048} autoComplete="off" />
        </FieldControl>
      </Field>
      <div className="activity-filter__field">
        <Label id="activity-outcome-label" htmlFor="activity-outcome">
          Outcome
        </Label>
        <NativeSelect
          id="activity-outcome"
          aria-labelledby="activity-outcome-label"
          name="outcome"
          defaultValue={shown.outcome ?? ""}
        >
          <option value="">Any</option>
          <option value="ok">OK</option>
          <option value="refused">Refused</option>
        </NativeSelect>
      </div>
      <Field>
        <FieldLabel>From (UTC)</FieldLabel>
        <FieldControl>
          <Input name="from" type="date" defaultValue={shown.from} />
        </FieldControl>
      </Field>
      <Field>
        <FieldLabel>To (UTC)</FieldLabel>
        <FieldControl>
          <Input name="to" type="date" defaultValue={shown.to} />
        </FieldControl>
      </Field>
      <div className="activity-filter__actions">
        <Button type="submit" intent="secondary">
          Show
        </Button>
        {filtered ? (
          <Button asChild intent="ghost">
            <Link href={ACTIVITY_PATH}>Clear</Link>
          </Button>
        ) : null}
      </div>
    </Form>
  );
}
