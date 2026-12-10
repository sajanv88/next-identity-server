"use client";

import {
  Badge,
  Checkbox,
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  Fieldset,
  FieldsetLegend,
} from "@nuvui/react";
import { useId } from "react";
import type { ApiChoices, ClientKind } from "../../types";
import "./api-access-fields.scss";

type Props = {
  choices: ApiChoices;
  kind: ClientKind;
  apis: readonly string[];
  scopes: readonly string[];
  errors?: { apis?: string | undefined; scopes?: string | undefined } | undefined;
};

/**
 * The APIs a client may ask tokens for and the API scopes it may ask for: checkboxes named
 * `apis` and `scopes`, from what the server offers now. The management API and its scopes are
 * offered to a service only. The server checks every value again.
 */
export function ApiAccessFields({ choices, kind, apis, scopes, errors }: Props) {
  const id = useId();
  const service = kind === "service";
  const apiOptions = choices.apis.filter((api) => service || !api.management);
  const scopeOptions = choices.scopes.filter((scope) => service || !scope.management);

  if (apiOptions.length === 0 && scopeOptions.length === 0) {
    return (
      <p className="api-access-fields__none">
        No APIs are configured. Set OAUTH_RESOURCES and OAUTH_API_SCOPES to offer them here.
      </p>
    );
  }

  return (
    <>
      {apiOptions.length > 0 ? (
        <Field>
          {/* The legend names the group; the field ties the hint and the error to it. */}
          <FieldControl>
            <Fieldset className="api-access-fields__options" data-field="apis">
              <FieldsetLegend className="api-access-fields__legend">APIs</FieldsetLegend>
              {apiOptions.map((api, index) => (
                <div key={api.identifier} className="api-access-fields__option">
                  <Checkbox
                    id={`${id}-api-${index}`}
                    name="apis"
                    value={api.identifier}
                    defaultChecked={apis.includes(api.identifier)}
                  />
                  <label htmlFor={`${id}-api-${index}`} className="api-access-fields__label">
                    <span className="api-access-fields__code">{api.identifier}</span>
                    {api.mcp ? <Badge variant="outline">MCP server</Badge> : null}
                    {api.management ? <Badge variant="outline">Management API</Badge> : null}
                  </label>
                </div>
              ))}
            </Fieldset>
          </FieldControl>
          <FieldDescription>
            {service
              ? "It gets tokens only for the APIs checked here."
              : "It gets tokens only for the APIs checked here, for the people who allow it."}
          </FieldDescription>
          <FieldError>{errors?.apis}</FieldError>
        </Field>
      ) : null}
      {scopeOptions.length > 0 ? (
        <Field>
          {/* The legend names the group; the field ties the hint and the error to it. */}
          <FieldControl>
            <Fieldset className="api-access-fields__options" data-field="scopes">
              <FieldsetLegend className="api-access-fields__legend">API scopes</FieldsetLegend>
              {scopeOptions.map((scope, index) => (
                <div key={scope.name} className="api-access-fields__option">
                  <Checkbox
                    id={`${id}-scope-${index}`}
                    name="scopes"
                    value={scope.name}
                    defaultChecked={scopes.includes(scope.name)}
                  />
                  <label htmlFor={`${id}-scope-${index}`} className="api-access-fields__label">
                    <span className="api-access-fields__code">{scope.name}</span>
                  </label>
                </div>
              ))}
            </Fieldset>
          </FieldControl>
          <FieldDescription>
            {service
              ? "The most its tokens may carry. At least one."
              : "Beside openid, profile, email and offline_access. People are asked to allow each one."}
          </FieldDescription>
          <FieldError>{errors?.scopes}</FieldError>
        </Field>
      ) : null}
    </>
  );
}

/** The first checkbox of a group, to move focus to when the group is wrong. */
export function firstCheckboxOf(form: HTMLFormElement | null, field: "apis" | "scopes") {
  return form?.querySelector<HTMLElement>(`[data-field="${field}"] [role="checkbox"]`) ?? null;
}
