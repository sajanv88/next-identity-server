"use client";

import { CopyIcon } from "@nuvui/icons";
import { Button } from "@nuvui/react";
import { useRef } from "react";
import { copyWithToast } from "../copy-text";
import "./copyable-value.scss";

/** A value to copy into an app's settings (a client ID, a secret, a token), with its button. */
export function CopyableValue({ value, label }: { value: string; label: string }) {
  const codeRef = useRef<HTMLElement>(null);
  const copy = () => copyWithToast(value, label, codeRef.current);
  return (
    <div className="copyable-value">
      <code ref={codeRef} className="copyable-value__code">
        {value}
      </code>
      <Button
        type="button"
        intent="secondary"
        size="sm"
        onClick={copy}
        aria-label={`Copy ${label}`}
      >
        <CopyIcon size={16} />
        Copy
      </Button>
    </div>
  );
}
