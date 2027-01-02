import { Alert, AlertDescription, AlertTitle } from "@nuvui/react";
import type { ReactNode } from "react";
import "./callout.scss";

/**
 * A note set apart from a post's text. It's part of the page from the start, not news, so its
 * role is a note whatever its intent.
 */
export function Callout({
  title,
  intent = "info",
  children,
}: {
  title?: string;
  intent?: "info" | "warning";
  children: ReactNode;
}) {
  return (
    <Alert intent={intent} role="note" className="callout">
      {title ? <AlertTitle>{title}</AlertTitle> : null}
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}
