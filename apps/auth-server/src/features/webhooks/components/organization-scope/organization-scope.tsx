"use client";

import { Checkbox, Fieldset, FieldsetLegend } from "@nuvui/react";
import { useId, useState } from "react";
import type { OrganizationChoice } from "../../types";
import "./organization-scope.scss";

/**
 * Which accounts a webhook hears about: every account, or only those chosen organizations
 * manage. Nothing to choose while there are no organizations. An organization deleted since
 * stays chosen, so the webhook never widens to every account by itself.
 */
export function OrganizationScope({
  organizations,
  checked,
}: {
  organizations: OrganizationChoice[];
  /** The organizations chosen when the form opens; empty for every account. */
  checked: readonly string[];
}) {
  const id = useId();
  const [scoped, setScoped] = useState(checked.length > 0);
  const known = new Set(organizations.map((organization) => organization.id));
  const gone = checked.filter((orgId) => !known.has(orgId));
  if (organizations.length === 0 && gone.length === 0) return null;

  return (
    <div className="organization-scope">
      <div className="organization-scope__switch">
        <Checkbox
          id={`${id}-scoped`}
          name="scoped"
          checked={scoped}
          onCheckedChange={(value) => setScoped(value === true)}
        />
        <label htmlFor={`${id}-scoped`} className="organization-scope__label">
          Only accounts at chosen organizations
          <span className="organization-scope__hint">
            Account events are then sent only for people those organizations manage: an email at one
            of their verified domains. Never for a server admin. App and trusted origin events are
            sent as before.
          </span>
        </label>
      </div>
      {scoped ? (
        <Fieldset className="organization-scope__list">
          <FieldsetLegend className="organization-scope__legend">Organizations</FieldsetLegend>
          {organizations.map((organization) => (
            <div key={organization.id} className="organization-scope__row">
              <Checkbox
                id={`${id}-${organization.id}`}
                name="organizationIds"
                value={organization.id}
                defaultChecked={checked.includes(organization.id)}
              />
              <label htmlFor={`${id}-${organization.id}`}>{organization.name}</label>
            </div>
          ))}
          {gone.map((orgId) => (
            <div key={orgId} className="organization-scope__row">
              <Checkbox id={`${id}-${orgId}`} name="organizationIds" value={orgId} defaultChecked />
              <label htmlFor={`${id}-${orgId}`} className="organization-scope__gone">
                An organization that no longer exists
              </label>
            </div>
          ))}
        </Fieldset>
      ) : null}
    </div>
  );
}
