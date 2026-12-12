import { Fragment, type ReactNode } from "react";

/**
 * A message whose {placeholders} are elements, such as links: "you agree to the {terms}". The
 * translation decides where they go in the sentence. A placeholder without a value is left as
 * it is.
 */
export function rich(template: string, values: Record<string, ReactNode>): ReactNode {
  return template.split(/(\{\w+\})/).map((part, index) => {
    const name = /^\{(\w+)\}$/.exec(part)?.[1];
    const value = name !== undefined && Object.hasOwn(values, name) ? values[name] : part;
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one message never move.
    return <Fragment key={index}>{value}</Fragment>;
  });
}
